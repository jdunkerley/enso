package org.enso.languageserver.text

import scala.collection.mutable.ArrayBuffer

/** Merges a change that another program made to a file with the edits of its
  * open buffer.
  */
object OutsideChange {

  /* Note [Merging An Outside Change]
   * ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~
   * Both sides are compared, line by line, with the text they have in common:
   * the one the file had when the language server last read or wrote it. Then
   *
   * - a line of that text stays unless one of the sides removed it;
   * - every line that a side added is in the result, in its place. Where both
   *   added lines, those of the file come first, and what they share comes once.
   *   But lines that the buffer added above one that the file replaced stay above
   *   it: there is no conflict, and a client that has not got the change has them
   *   in that order.
   *
   * So nothing that either side typed is lost. Where both changed the same line,
   * both versions are there, one below the other. That may not compile, but it
   * can be seen, and choosing one of them would drop the other in silence.
   *
   * The metadata at the end of the file (the ids and positions of the nodes) is
   * two lines of JSON, which cannot be merged like this. It is taken from the
   * side that changed it, and from the buffer if both did: then the positions
   * that nodes got outside are lost, but no code is. The metadata may belong to
   * other code than the file's, which the clients know how to handle: it holds a
   * snapshot of its code (`ide.snapshot`).
   *
   * `mergeOutsideChange` in `app/ydoc-server/src/outsideChange.ts` is the same
   * merge, for edits which have not reached the language server. Keep the two
   * alike; their tests share the cases in `outside-change-cases.json`.
   */

  /** The line between the code and the metadata: the same as in the parser that
    * the runtime uses (`lib/rust/parser/src/metadata.rs`), a whole line. A
    * comment that only starts like it is code.
    */
  private val MetadataTag = "\n\n\n#### METADATA ####\n"

  /** Up to so many pairs of lines are compared in full (see [[Matching]]). */
  private val MaxPairs = 4000000L

  /** Merges the two changes of a file. All line ends of the result are `\n`: that
    * they differ is no change (see [[LineEnds]]).
    *
    * @param base the contents that both sides started from
    * @param disk the contents of the file on disk
    * @param buffer the contents of the buffer
    * @param maxPairs up to so many pairs of lines are compared in full
    * @return the contents with both changes
    */
  def merge(
    base: String,
    disk: String,
    buffer: String,
    maxPairs: Long = MaxPairs
  ): String = {
    val (baseCode, baseMetadata)     = split(LineEnds.toUnix(base))
    val (diskCode, diskMetadata)     = split(LineEnds.toUnix(disk))
    val (bufferCode, bufferMetadata) = split(LineEnds.toUnix(buffer))
    val metadata =
      if (bufferMetadata == baseMetadata) diskMetadata else bufferMetadata
    val code = mergeLines(baseCode, diskCode, bufferCode, maxPairs)
    // Without metadata, what follows a marker in the code would be taken for it.
    if (metadata.isEmpty && code.contains(MetadataTag)) code + MetadataTag
    else code + metadata
  }

  private def split(contents: String): (String, String) = {
    val at = contents.lastIndexOf(MetadataTag)
    if (at < 0) (contents, "") else contents.splitAt(at)
  }

  private def mergeLines(
    base: String,
    disk: String,
    buffer: String,
    maxPairs: Long
  ): String =
    if (buffer == base || buffer == disk) disk
    else if (disk == base) buffer
    else {
      val baseLines   = lines(base)
      val diskDiff    = Diff.of(baseLines, lines(disk), maxPairs)
      val bufferDiff  = Diff.of(baseLines, lines(buffer), maxPairs)
      val mergedLines = Vector.newBuilder[String]
      for (i <- 0 to baseLines.length) {
        val isBufferLineAbove = diskDiff.removed(i) && !bufferDiff.removed(i)
        mergedLines ++= (
          if (isBufferLineAbove) union(bufferDiff.added(i), diskDiff.added(i))
          else union(diskDiff.added(i), bufferDiff.added(i))
        )
        if (
          i < baseLines.length && !diskDiff.removed(i) && !bufferDiff.removed(i)
        ) {
          mergedLines += baseLines(i)
        }
      }
      mergedLines.result().mkString("\n")
    }

  private def lines(text: String): Vector[String] =
    text.split("\n", -1).toVector

  /** Both, one after the other, with what they start and end with alike once. */
  private def union(
    first: Vector[String],
    second: Vector[String]
  ): Vector[String] = {
    val start      = commonPrefix(first, second)
    val firstRest  = first.drop(start)
    val secondRest = second.drop(start)
    val end        = commonPrefix(firstRest.reverse, secondRest.reverse)
    first.dropRight(end) ++ secondRest.dropRight(end) ++ firstRest.takeRight(
      end
    )
  }

  private def commonPrefix(a: Vector[String], b: Vector[String]): Int =
    a.lazyZip(b).takeWhile { case (x, y) => x == y }.size

  /** How a text differs from its base.
    *
    * @param added the lines added before each line of the base, and at its end
    * @param removed whether each line of the base was removed
    */
  private case class Diff(
    added: Map[Int, Vector[String]],
    removed: Set[Int]
  )

  private object Diff {
    def of(
      base: Vector[String],
      other: Vector[String],
      maxPairs: Long
    ): Diff = {
      val added   = Map.newBuilder[Int, Vector[String]]
      val removed = Set.newBuilder[Int]
      var a       = 0
      var b       = 0
      val matches =
        new Matching(base, other, maxPairs).all :+ ((base.length, other.length))
      for ((matchA, matchB) <- matches) {
        if (b < matchB) added += a -> other.slice(b, matchB)
        removed ++= a until matchA
        a = matchA + 1
        b = matchB + 1
      }
      Diff(
        added.result().withDefaultValue(Vector.empty),
        removed.result()
      )
    }
  }

  /** The lines that two texts have in common, in the same order in both: as many
    * as there can be, if there are not too many pairs to compare them all.
    * Otherwise the lines that are there once on both sides are matched first, and
    * then what is between them (as patience diff does). A part without such lines
    * is compared piece by piece, which may miss some.
    */
  private class Matching(
    a: Vector[String],
    b: Vector[String],
    maxPairs: Long
  ) {
    private val matches = ArrayBuffer.empty[(Int, Int)]

    /** The places of the common lines in both texts. */
    lazy val all: Vector[(Int, Int)] = {
      matchParts(0, a.length, 0, b.length)
      matches.toVector
    }

    private def matchParts(
      aFrom: Int,
      aUntil: Int,
      bFrom: Int,
      bUntil: Int
    ): Unit = {
      var aStart = aFrom
      var bStart = bFrom
      while (aStart < aUntil && bStart < bUntil && a(aStart) == b(bStart)) {
        matches += ((aStart, bStart))
        aStart += 1
        bStart += 1
      }
      var end = 0
      while (
        aStart < aUntil - end && bStart < bUntil - end &&
        a(aUntil - end - 1) == b(bUntil - end - 1)
      ) end += 1
      val aEnd = aUntil - end
      val bEnd = bUntil - end
      if ((aEnd - aStart).toLong * (bEnd - bStart) <= maxPairs) {
        longestCommonSubsequence(aStart, aEnd, bStart, bEnd)
      } else {
        val anchors = uniqueCommonLines(aStart, aEnd, bStart, bEnd)
        for ((anchorA, anchorB) <- anchors) {
          matchParts(aStart, anchorA, bStart, anchorB)
          matches += ((anchorA, anchorB))
          aStart = anchorA + 1
          bStart = anchorB + 1
        }
        if (anchors.nonEmpty) matchParts(aStart, aEnd, bStart, bEnd)
        else matchPiece(aStart, aEnd, bStart, bEnd)
      }
      for (i <- 0 until end) matches += ((aEnd + i, bEnd + i))
    }

    /** Compares the starts of two long parts in full, and then the rest. */
    private def matchPiece(
      aStart: Int,
      aEnd: Int,
      bStart: Int,
      bEnd: Int
    ): Unit = {
      val rows    = aEnd - aStart
      val columns = bEnd - bStart
      val side    = math.sqrt(maxPairs.toDouble).toLong.max(1)
      val aPiece  = rows.toLong.min(side.max(maxPairs / columns)).toInt
      val bPiece  = columns.toLong.min(side.max(maxPairs / rows)).toInt
      matchParts(aStart, aStart + aPiece, bStart, bStart + bPiece)
      // On from the last common line, unless that is a small step.
      val (a, b) = matches.lastOption
        .map { case (lastA, lastB) => (lastA + 1, lastB + 1) }
        .filter { case (a, b) =>
          a - aStart > aPiece / 2 && b - bStart > bPiece / 2
        }
        .getOrElse((aStart + aPiece, bStart + bPiece))
      matchParts(a, aEnd, b, bEnd)
    }

    private def longestCommonSubsequence(
      aStart: Int,
      aEnd: Int,
      bStart: Int,
      bEnd: Int
    ): Unit = {
      val rows    = aEnd - aStart
      val columns = bEnd - bStart
      // common(i)(j): the longest common subsequence of a from i and b from j
      val common = Array.ofDim[Int](rows + 1, columns + 1)
      for {
        i <- (0 until rows).reverse
        j <- (0 until columns).reverse
      } {
        common(i)(j) =
          if (a(aStart + i) == b(bStart + j)) common(i + 1)(j + 1) + 1
          else common(i + 1)(j).max(common(i)(j + 1))
      }
      var i = 0
      var j = 0
      while (i < rows && j < columns) {
        if (a(aStart + i) == b(bStart + j)) {
          matches += ((aStart + i, bStart + j))
          i += 1
          j += 1
        } else if (common(i + 1)(j) >= common(i)(j + 1)) i += 1
        else j += 1
      }
    }

    /** The most of the lines that are once in each part which are in the same
      * order in both.
      */
    private def uniqueCommonLines(
      aStart: Int,
      aEnd: Int,
      bStart: Int,
      bEnd: Int
    ): List[(Int, Int)] = {
      val inA = uniqueLines(a, aStart, aEnd)
      val inB = uniqueLines(b, bStart, bEnd).toMap
      // The longest increasing subsequence of the places in b: ends(n) is one of
      // n + 1 lines, last line first, whose last place is the lowest.
      val ends = ArrayBuffer.empty[List[(Int, Int)]]
      for {
        (line, i) <- inA
        j         <- inB.get(line)
      } {
        var low  = 0
        var high = ends.length
        while (low < high) {
          val middle = (low + high) / 2
          if (ends(middle).head._2 < j) low = middle + 1 else high = middle
        }
        val longer = (i, j) :: (if (low > 0) ends(low - 1) else Nil)
        if (low < ends.length) ends(low) = longer else ends += longer
      }
      ends.lastOption.getOrElse(Nil).reverse
    }

    /** The lines that are there once, with their places, in order. */
    private def uniqueLines(
      lines: Vector[String],
      start: Int,
      end: Int
    ): Vector[(String, Int)] = {
      val counts =
        lines.slice(start, end).groupMapReduce(identity)(_ => 1)(_ + _)
      (start until end).toVector.collect {
        case i if counts(lines(i)) == 1 => lines(i) -> i
      }
    }
  }
}

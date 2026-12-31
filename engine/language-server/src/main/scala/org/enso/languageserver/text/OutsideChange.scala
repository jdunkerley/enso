package org.enso.languageserver.text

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

  private val MetadataTag = "\n\n\n#### METADATA ####"

  /** Merges the two changes of a file.
    *
    * @param base the contents that both sides started from
    * @param disk the contents of the file on disk
    * @param buffer the contents of the buffer
    * @return the contents with both changes
    */
  def merge(base: String, disk: String, buffer: String): String =
    if (buffer == base || buffer == disk) disk
    else if (disk == base) buffer
    else {
      val (baseCode, baseMetadata)     = split(base)
      val (diskCode, diskMetadata)     = split(disk)
      val (bufferCode, bufferMetadata) = split(buffer)
      val metadata =
        if (bufferMetadata == baseMetadata) diskMetadata else bufferMetadata
      mergeLines(baseCode, diskCode, bufferCode) + metadata
    }

  private def split(contents: String): (String, String) = {
    val at = contents.lastIndexOf(MetadataTag)
    if (at < 0) (contents, "") else contents.splitAt(at)
  }

  private def mergeLines(base: String, disk: String, buffer: String): String =
    if (buffer == base || buffer == disk) disk
    else if (disk == base) buffer
    else {
      val baseLines   = lines(base)
      val diskDiff    = Diff.of(baseLines, lines(disk))
      val bufferDiff  = Diff.of(baseLines, lines(buffer))
      val mergedLines = Vector.newBuilder[String]
      for (i <- 0 to baseLines.length) {
        mergedLines ++= union(diskDiff.added(i), bufferDiff.added(i))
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

    /** More pairs of lines than this are not compared: the lines between those
      * that the texts start and end with alike count as replaced.
      */
    private val MaxPairs = 4000000L

    def of(base: Vector[String], other: Vector[String]): Diff = {
      val start = commonPrefix(base, other)
      val end =
        commonPrefix(base.drop(start).reverse, other.drop(start).reverse)
      val a       = base.slice(start, base.length - end)
      val b       = other.slice(start, other.length - end)
      val added   = Map.newBuilder[Int, Vector[String]]
      val removed = Set.newBuilder[Int]
      if (a.length.toLong * b.length > MaxPairs) {
        added += start -> b
        removed ++= start until (start + a.length)
      } else {
        // common(i)(j): the longest common subsequence of a from i and b from j
        val common = Array.ofDim[Int](a.length + 1, b.length + 1)
        for {
          i <- a.indices.reverse
          j <- b.indices.reverse
        } {
          common(i)(j) =
            if (a(i) == b(j)) common(i + 1)(j + 1) + 1
            else common(i + 1)(j).max(common(i)(j + 1))
        }
        var i        = 0
        var j        = 0
        var addedAt  = 0
        var newLines = Vector.empty[String]
        def endChange(): Unit = {
          if (newLines.nonEmpty) added += (start + addedAt) -> newLines
          newLines = Vector.empty
        }
        while (i < a.length || j < b.length) {
          if (i < a.length && j < b.length && a(i) == b(j)) {
            endChange()
            i += 1
            j += 1
            addedAt = i
          } else if (
            j >= b.length ||
            (i < a.length && common(i + 1)(j) >= common(i)(j + 1))
          ) {
            removed += start + i
            i += 1
          } else {
            newLines :+= b(j)
            j += 1
          }
        }
        endChange()
      }
      Diff(
        added.result().withDefaultValue(Vector.empty),
        removed.result()
      )
    }
  }
}

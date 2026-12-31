package org.enso.languageserver.text

/** The line ends of files.
  *
  * A buffer always has `\n`. The runtime and the clients take only that: with
  * others, they do not find the metadata of a file. A checkout by git on Windows
  * gives a file `\r\n`, which is no change of what is in it.
  *
  * A file keeps the line ends it has when it is written: `\r\n` if every line
  * has them, and `\n` otherwise, also if it has some of both.
  */
object LineEnds {

  /** The text as a buffer has it. */
  def toUnix(text: String): String = text.replace("\r\n", "\n")

  /** The text of a buffer, with the line ends of the present contents of the file
    * it is written to.
    */
  def like(present: Option[String], text: String): String =
    if (present.exists(isWindows)) text.replace("\n", "\r\n") else text

  private def isWindows(text: String): Boolean = {
    val lineBreaks = text.indices.filter(text.charAt(_) == '\n')
    lineBreaks.nonEmpty &&
    lineBreaks.forall(at => at > 0 && text.charAt(at - 1) == '\r')
  }
}

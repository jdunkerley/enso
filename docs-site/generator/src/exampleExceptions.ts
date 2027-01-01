/**
 * @file The examples `check-examples` does not expect to run and give what they state, each with its
 * reason. An entry that is no longer needed fails the check. An example is named
 * `<module>.<page title> <its number on the page>`, as a failure prints it.
 */

export type SideEffect = 'network' | 'files' | 'process' | 'database'

export interface ExampleException {
  example: string
  reason: string
  /** It is compiled and not run: it reaches outside the process in this way. */
  notRun?: SideEffect
  /** It does not compile, or fails when it runs, with a message that contains this. */
  fails?: string
  /** It runs, and does not give what it states. */
  differs?: true
}

export const EXAMPLE_EXCEPTIONS: readonly ExampleException[] = [
  {
    example: 'Standard.Base.Data.Text.Extensions.Text.cleanse 1',
    reason: 'works on a `text` the reader has',
    fails: 'The name `text` could not be found.',
  },
  {
    example: 'Standard.Base.Network.HTTP.Response_Body.Response_Body.decode_as_json 1',
    reason: 'sends a request',
    notRun: 'network',
  },
  {
    example: 'Standard.Base.Network.HTTP.Response_Body.Response_Body.write 1',
    reason: 'sends a request',
    notRun: 'network',
  },
  {
    example: 'Standard.Base.System.Process.Process_Builder.Process_Builder.set_arguments 1',
    reason: 'starts a process',
    notRun: 'process',
  },
  {
    example: 'Standard.Base.System.Process.Process_Builder.Process_Builder.set_stdin 1',
    reason: 'starts a process',
    notRun: 'process',
  },
  {
    example: 'Standard.Base.System.Process.Process_Builder.Process_Builder.create 1',
    reason: 'starts a process',
    notRun: 'process',
  },
  {
    example: 'Standard.Base.System.File.File.read 1',
    reason: 'sends a request',
    notRun: 'network',
  },
  {
    example: 'Standard.Base.System.File.File.read 2',
    reason: 'sends a request',
    notRun: 'network',
  },
  {
    example: 'Standard.Base.System.File.File.create_directory 1',
    reason: 'writes or deletes files',
    notRun: 'files',
  },
  {
    example: 'Standard.Base.System.File.File.delete 1',
    reason: 'writes or deletes files',
    notRun: 'files',
  },
  {
    example: 'Standard.Base.System.File.File.delete_if_exists 1',
    reason: 'writes or deletes files',
    notRun: 'files',
  },
  {
    example: 'Standard.Base.System.File.Write_Extensions.Vector.write_bytes 1',
    reason: 'writes or deletes files',
    notRun: 'files',
  },
  {
    example: 'Standard.Base.System.File.Write_Extensions.Vector.write_bytes 2',
    reason: 'writes or deletes files',
    notRun: 'files',
  },
  {
    example: 'Standard.Base.Error.Error.catch 3',
    reason: 'needs an error type the reader defines',
    fails: 'The name `Some_Error` could not be found.',
  },
  {
    example: 'Standard.Base.Error.Error.map_error 1',
    reason: 'shows an error on purpose',
    fails: 'The element 10 was not found.',
  },
  {
    example: 'Standard.Base.Error.Error.if_not_error 1',
    reason: 'works on a `file` the reader has',
    fails: 'The name `file` could not be found.',
  },
  {
    example: 'Standard.Base.Error.Any.map_error 1',
    reason: 'shows an error on purpose',
    fails: 'Example_Error_Type.Error',
  },
  {
    example: 'Standard.Base.Error.Any.if_not_error 1',
    reason: 'works on a `file` the reader has',
    fails: 'The name `file` could not be found.',
  },
  {
    example: 'Standard.Base.Data.Array.Array.sort 3',
    reason: 'needs a type the reader defines',
    fails: 'The name `My_Type` could not be found.',
  },
  {
    example: 'Standard.Base.Network.HTTP.HTTP.clear_response_cache 1',
    reason: 'bug: it calls `EnsoSecretHelper.getCache`, which does not exist',
    fails: 'getCache',
  },
  {
    example: 'Standard.Base.Panic.Panic.recover 1',
    reason: 'shows an error on purpose',
    fails: 'Illegal Argument: Oh!',
  },
  {
    example: 'Standard.Base.Panic.Panic.recover 2',
    reason: 'shows an error on purpose',
    fails: 'Illegal Argument: Oh!',
  },
  {
    example: 'Standard.Base.Network.HTTP.Response.Response.headers 1',
    reason: 'sends a request',
    notRun: 'network',
  },
  {
    example: 'Standard.Base.Network.HTTP.Response.Response.headers 2',
    reason: 'sends a request',
    notRun: 'network',
  },
  {
    example: 'Standard.Base.Network.HTTP.Response.Response.body 1',
    reason: 'sends a request',
    notRun: 'network',
  },
  {
    example: 'Standard.Base.Network.HTTP.Response.Response.code 1',
    reason: 'sends a request',
    notRun: 'network',
  },
  {
    example: 'Standard.Base.Network.HTTP.Response.Response.decode_as_json 1',
    reason: 'sends a request',
    notRun: 'network',
  },
  {
    example: 'Standard.Base.Network.HTTP.Response.Response.write 1',
    reason: 'sends a request',
    notRun: 'network',
  },
  {
    example: 'Standard.Base.Data.Vector.Vector.sort 3',
    reason: 'needs a type the reader defines',
    fails: 'The name `My_Type` could not be found.',
  },
  {
    example: 'Standard.Base.Nothing.Nothing.if_not_nothing 1',
    reason: 'works on a `my_result` the reader has',
    fails: 'The name `my_result` could not be found.',
  },
  {
    example: 'Standard.Base.Nothing.Any.if_not_nothing 1',
    reason: 'works on a `my_result` the reader has',
    fails: 'The name `my_result` could not be found.',
  },
  {
    example: 'Standard.Base.Data.read 1',
    reason: 'sends a request',
    notRun: 'network',
  },
  {
    example: 'Standard.Base.Data.read 2',
    reason: 'sends a request',
    notRun: 'network',
  },
  {
    example: 'Standard.Base.Data.fetch 1',
    reason: 'works on a `URL` the reader has',
    fails: 'The name `URL` could not be found.',
  },
  {
    example: 'Standard.Base.Data.fetch 2',
    reason: 'works on a `URL` the reader has',
    fails: 'The name `URL` could not be found.',
  },
  {
    example: 'Standard.Base.Data.post 1',
    reason: 'posts to a `url_post` the reader has',
    fails: 'The name `url_post` could not be found.',
  },
  {
    example: 'Standard.Base.Data.post 2',
    reason: 'posts to a `url_post` the reader has',
    fails: 'The name `url_post` could not be found.',
  },
  {
    example: 'Standard.Base.Data.post 3',
    reason: 'posts to a `url_post` the reader has',
    fails: 'The name `url_post` could not be found.',
  },
  {
    example: 'Standard.Base.Data.post 4',
    reason: 'posts to a `url_post` the reader has',
    fails: 'The name `url_post` could not be found.',
  },
  {
    example: 'Standard.Base.Data.post 5',
    reason: 'posts to a `url_post` the reader has',
    fails: 'The name `url_post` could not be found.',
  },
  {
    example: 'Standard.Base.Data.post 6',
    reason: 'posts to a `url_post` the reader has',
    fails: 'The name `url_post` could not be found.',
  },
  {
    example: 'Standard.Base.Data.post 7',
    reason: 'posts to a `url_post` the reader has',
    fails: 'The name `url_post` could not be found.',
  },
  {
    example: 'Standard.Base.Data.post 8',
    reason: 'posts to a `url_post` the reader has',
    fails: 'The name `url_post` could not be found.',
  },
  {
    example: 'Standard.Base.System.Process.run 1',
    reason: 'starts a process',
    notRun: 'process',
  },
  {
    example: 'Standard.Table.Table.Table.aggregate 2',
    reason: 'the order of the groups is not defined',
    differs: true,
  },
  {
    example: 'Standard.Table.Table.Table.take 1',
    reason: 'works on a `table` the reader has',
    fails: 'The name `table` could not be found.',
  },
  {
    example: 'Standard.Table.Table.Table.take 2',
    reason: 'works on a `table` the reader has',
    fails: 'The name `table` could not be found.',
  },
  {
    example: 'Standard.Table.Table.Table.drop 1',
    reason: 'works on a `table` the reader has',
    fails: 'The name `table` could not be found.',
  },
  {
    example: 'Standard.Table.Table.Table.drop 2',
    reason: 'works on a `table` the reader has',
    fails: 'The name `table` could not be found.',
  },
  {
    example: 'Standard.Table.Table.Table.transpose 1',
    reason: 'is a drawing of the input and result tables, not code',
    fails: 'The name `Id` could not be found.',
  },
  {
    example: 'Standard.Table.Table.Table.transpose 2',
    reason: 'is a drawing of the input and result tables, not code',
    fails: 'The name `Id` could not be found.',
  },
  {
    example: 'Standard.Table.Table.Table.cross_tab 1',
    reason: 'is a drawing of the input and result tables, not code',
    fails: 'The name `Id` could not be found.',
  },
  {
    example: 'Standard.Table.Table.Table.cross_tab 2',
    reason: 'is a drawing of the input and result tables, not code',
    fails: 'The name `Id` could not be found.',
  },
  {
    example: 'Standard.Table.Table.Table.write 1',
    reason: 'writes or deletes files',
    notRun: 'files',
  },
  {
    example: 'Standard.Table.Table.Table.write 2',
    reason: 'writes or deletes files',
    notRun: 'files',
  },
  {
    example: 'Standard.Table.Table.Table.fill_nothing 1',
    reason: 'works on a `table` the reader has',
    fails: 'The name `table` could not be found.',
  },
  {
    example: 'Standard.Table.Table.Table.fill_empty 1',
    reason: 'works on a `table` the reader has',
    fails: 'The name `table` could not be found.',
  },
  {
    example: 'Standard.Table.Table.Table.text_replace 1',
    reason: 'works on a `table` the reader has',
    fails: 'The name `table` could not be found.',
  },
  {
    example: 'Standard.Table.Table.Table.text_replace 2',
    reason: 'works on a `table` the reader has',
    fails: 'The name `table` could not be found.',
  },
  {
    example: 'Standard.Table.Table.Table.text_replace 3',
    reason: 'works on a `table` the reader has',
    fails: 'The name `table` could not be found.',
  },
  {
    example: 'Standard.Table.Column.Column.text_replace 1',
    reason: 'works on a `column` the reader has',
    fails: 'The name `column` could not be found.',
  },
  {
    example: 'Standard.Table.Column.Column.text_replace 2',
    reason: 'works on a `column` the reader has',
    fails: 'The name `column` could not be found.',
  },
  {
    example: 'Standard.Table.Column.Column.text_replace 3',
    reason: 'works on a `column` the reader has',
    fails: 'The name `column` could not be found.',
  },
  {
    example: 'Standard.Table.Column.Column.text_cleanse 1',
    reason: 'works on a `column` the reader has',
    fails: 'The name `column` could not be found.',
  },
  {
    example: 'Standard.Table.Column.Column.format 5',
    reason: 'takes a `numeric_type` the reader chooses',
    fails: 'The name `numeric_type` could not be found.',
  },
]

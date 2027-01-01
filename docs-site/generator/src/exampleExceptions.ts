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
  {
    example: 'Standard.AWS.AWS.AWS.signed_post 1',
    reason: 'sends a request, and needs an AWS account',
    notRun: 'network',
  },
  {
    example: 'Standard.Database.Extensions.Upload_Table.Table.delete_rows 1',
    reason: 'works on a `students` table the reader has',
    fails: 'The name `students` could not be found.',
  },
  {
    example: 'Standard.Database.DB_Table.DB_Table.limit 1',
    reason: 'works on a `table` the reader has',
    fails: 'The name `table` could not be found.',
  },
  {
    example: 'Standard.Fixed_Width.Fixed_Width_Format.Infer_Layout.Left 1',
    reason: 'is a drawing of a file and its columns, not code',
    fails: 'The name `one` could not be found.',
  },
  {
    example: 'Standard.Fixed_Width.Fixed_Width_Format.Infer_Layout.Left 2',
    reason: 'is a drawing of a file and its columns, not code',
    fails: 'The name `one` could not be found.',
  },
  {
    example: 'Standard.Fixed_Width.Fixed_Width_Format.Infer_Layout.Right 1',
    reason: 'is a drawing of a file and its columns, not code',
    fails: 'The name `one` could not be found.',
  },
  {
    example: 'Standard.Fixed_Width.Fixed_Width_Format.Infer_Layout.Right 2',
    reason: 'is a drawing of a file and its columns, not code',
    fails: 'The name `one` could not be found.',
  },
  {
    example: 'Standard.Generic_JDBC.Generic_JDBC_Connection.Generic_JDBC_Connection.connect 1',
    reason: 'needs an H2 database and its driver, which the engine does not ship',
    notRun: 'database',
  },
  {
    example: 'Standard.Generic_JDBC.Generic_JDBC_Connection.Generic_JDBC_Connection.close 1',
    reason: 'needs an H2 database and its driver, which the engine does not ship',
    notRun: 'database',
  },
  {
    example: 'Standard.Generic_JDBC.Generic_JDBC_Connection.Generic_JDBC_Connection.databases 1',
    reason: 'needs an H2 database and its driver, which the engine does not ship',
    notRun: 'database',
  },
  {
    example: 'Standard.Generic_JDBC.Generic_JDBC_Connection.Generic_JDBC_Connection.schemas 1',
    reason: 'needs an H2 database and its driver, which the engine does not ship',
    notRun: 'database',
  },
  {
    example: 'Standard.Generic_JDBC.Generic_JDBC_Connection.Generic_JDBC_Connection.execute 1',
    reason: 'needs an H2 database and its driver, which the engine does not ship',
    notRun: 'database',
  },
  {
    example: 'Standard.Generic_JDBC.Generic_JDBC_Connection.Generic_JDBC_Connection.read 1',
    reason: 'needs an H2 database and its driver, which the engine does not ship',
    notRun: 'database',
  },
  {
    example: 'Standard.Generic_JDBC.Generic_JDBC_Connection.Generic_JDBC_Connection.read 2',
    reason: 'needs an H2 database and its driver, which the engine does not ship',
    notRun: 'database',
  },
  {
    example: 'Standard.Generic_JDBC.Generic_JDBC_Connection.Generic_JDBC_Connection.tables 1',
    reason: 'needs an H2 database and its driver, which the engine does not ship',
    notRun: 'database',
  },
  {
    example: 'Standard.Image.Image.Image.read 1',
    reason: 'reads an `image.png` the reader has',
    fails: 'Failed to read the file (image.png)',
  },
  {
    example: 'Standard.Image.Image.Image.read 2',
    reason: 'reads an `image.png` the reader has',
    fails: 'Failed to read the file (image.png)',
  },
  {
    example: 'Standard.Image.Image.Image.read 3',
    reason: 'reads an `image.png` the reader has',
    fails: 'Failed to read the file (image.png)',
  },
  {
    example: 'Standard.Image.Image.Image.write 1',
    reason: 'writes a file',
    notRun: 'files',
  },
  {
    example: 'Standard.Image.Image.Image.write 2',
    reason: 'writes a file',
    notRun: 'files',
  },
  {
    example: 'Standard.Image.Image.Image.write 3',
    reason: 'writes a file',
    notRun: 'files',
  },
  {
    example: 'Standard.Test.Extensions.Any.should_succeed 1',
    reason: 'writes a file',
    notRun: 'files',
  },
  {
    example: 'Standard.Test.Extensions.Error.should_succeed 1',
    reason: 'writes a file',
    notRun: 'files',
  },
  {
    example: 'Standard.Test.Test.Test.fail 1',
    reason: 'shows a failure on purpose',
    fails: 'Something went wrong.',
  },
  {
    example: 'Standard.XML.Table_Extensions.Table.to_xml 1',
    reason: 'is a drawing of the input table and the XML, not code',
    fails: 'The name `Title` could not be found.',
  },
  {
    example: 'Standard.XML.Table_Extensions.Table.to_xml 2',
    reason: 'is a drawing of the input table and the XML, not code',
    fails: 'The name `Books` could not be found.',
  },
  {
    example: 'Standard.XML.XML.XML_Document.from_file 1',
    reason: 'reads a `doc.xml` the reader has',
    fails: 'does not exist',
  },
  {
    example: 'Standard.Base.Error.throw (private) 1',
    reason: 'panics or throws on purpose',
    fails: 'Oops',
  },
  {
    example: 'Standard.Base.Errors.Problem_Behavior.attach_problems_before (private) 1',
    reason: 'works on computations the reader has',
    fails: 'The name `preflight_checks` could not be found.',
  },
  {
    example: 'Standard.Base.Errors.Problem_Behavior.attach_problems_after (private) 1',
    reason: 'works on computations the reader has',
    fails: 'The name `compute_result` could not be found.',
  },
  {
    example: 'Standard.Base.Errors.Unimplemented.throw (private) 1',
    reason: 'panics or throws on purpose',
    fails: 'Not written yet.',
  },
  {
    example: 'Standard.Base.IO.readln (private) 1',
    reason: 'reads from the console',
    notRun: 'process',
  },
  {
    example: 'Standard.Base.Internal.Instrumentor.on_return (private) 1',
    reason: 'instruments a node that only the IDE has',
    fails: 'Method `instrument` of type Unresolved could not be found.',
  },
  {
    example: 'Standard.Base.Meta.arguments (private) 1',
    reason: 'panics or throws on purpose',
    fails: 'Missing 1 arguments',
  },
  {
    example: 'Standard.Base.Network.HTTP.new (private) 1',
    reason: 'makes a client, which the check counts as the network',
    notRun: 'network',
  },
  {
    example: 'Standard.Base.Network.HTTP.new (private) 2',
    reason: 'makes a client, which the check counts as the network',
    notRun: 'network',
  },
  {
    example: 'Standard.Base.Network.HTTP.new (private) 3',
    reason: 'makes a client, which the check counts as the network',
    notRun: 'network',
  },
  {
    example: 'Standard.Base.Network.HTTP.Response.to_js_object (private) 1',
    reason: 'sends a request',
    notRun: 'network',
  },
  {
    example: 'Standard.Base.Panic.throw (private) 1',
    reason: 'panics or throws on purpose',
    fails: 'Oh no!',
  },
  {
    example: 'Standard.Base.Panic.throw (private) 2',
    reason: 'panics or throws on purpose',
    fails: 'foo',
  },
  {
    example: 'Standard.Base.Panic.rethrow (private) 1',
    reason: 'panics or throws on purpose',
    fails: 'My_Error.Error',
  },
  {
    example: 'Standard.Base.Panic.with_finalizer (private) 1',
    reason: 'panics or throws on purpose',
    fails: 'Illegal State: Foo',
  },
  {
    example: 'Standard.Base.Polyglot.get_member (private) 1',
    reason: 'works on an object `o` the reader has',
    fails: 'The name `o` could not be found.',
  },
  {
    example: 'Standard.Base.Polyglot.get_members (private) 1',
    reason: 'works on an object `o` the reader has',
    fails: 'The name `o` could not be found.',
  },
  {
    example: 'Standard.Base.Polyglot.add_to_class_path (private) 1',
    reason: 'changes the class path of the process',
    notRun: 'process',
  },
  {
    example: 'Standard.Base.Runtime.State.get (private) 1',
    reason: 'needs a state the caller has set up',
    fails: 'State is not initialized for type Float.',
  },
  {
    example: 'Standard.Base.Runtime.State.put (private) 1',
    reason: 'needs a state the caller has set up',
    fails: 'State is not initialized for type Text.',
  },
  {
    example: 'Standard.Base.System.exit (private) 1',
    reason: 'ends the process',
    notRun: 'process',
  },
  {
    example: 'Standard.Base.System.File.with_output_stream (private) 1',
    reason: 'writes a file',
    notRun: 'files',
  },
  {
    example: 'Standard.Base.System.Process.new_builder (private) 1',
    reason: 'starts a process',
    notRun: 'process',
  },
  {
    example: 'Standard.Base.Warning.with_suspended (private) 1',
    reason: "is a pattern over the reader's functions",
    fails: 'The name `foo` could not be found.',
  },
  {
    example: 'Standard.Base.Warning.map_attached_warnings (private) 1',
    reason: 'works on a `value` with warnings the reader has',
    fails: 'The name `Matching.No_Matches_Found` could not be found.',
  },
  {
    example: 'Standard.Base.Warning.map_warnings_and_errors (private) 1',
    reason: 'works on a `value` with warnings the reader has',
    fails: 'The name `Matching.No_Matches_Found` could not be found.',
  },
  {
    example: 'Standard.Base.Warning.detach_selected_warnings (private) 1',
    reason: 'works on a `value` with warnings the reader has',
    fails: 'The name `value` could not be found.',
  },
  {
    example: 'Standard.Base.Warning.merge_matched_warnings (private) 1',
    reason: 'works on a `value` with warnings the reader has',
    fails: 'The name `value` could not be found.',
  },
  {
    example: 'Standard.Generic_JDBC.Generic_JDBC_Connection.quote_identifier (private) 1',
    reason: 'works on a `connection` to a database the reader has',
    fails: 'The name `connection` could not be found.',
  },
  {
    example: 'Standard.Generic_JDBC.Generic_JDBC_Connection.quote_literal (private) 1',
    reason: 'works on a `connection` to a database the reader has',
    fails: 'The name `connection` could not be found.',
  },
  {
    example: 'Standard.Table.Column.const (private) 1',
    reason: 'works on a `column` the reader has',
    fails: 'The name `column` could not be found.',
  },
  {
    example: 'Standard.Table.Table.filter_by_expression (private) 1',
    reason: 'works on a `people` table the reader has',
    fails: 'The name `people` could not be found.',
  },
  {
    example: 'Standard.Test.Frame_Hider.hide (private) 1',
    reason: 'is a sketch with `...`, not code',
    fails: 'The name `Frame_Hider` could not be found.',
  },
  {
    example: 'Standard.Test.Frame_Hider.unhide (private) 1',
    reason: 'is a sketch with `...`, not code',
    fails: 'translateExpression.',
  },
  {
    example: 'Standard.Test.Frame_Hider.unhide_1 (private) 1',
    reason: 'is a sketch with `...`, not code',
    fails: 'translateExpression.',
  },
  {
    example: 'Standard.Test.Frame_Hider.unhide_2 (private) 1',
    reason: 'is a sketch with `...`, not code',
    fails: 'translateExpression.',
  },
  {
    example: 'Standard.XML.XML.from_stream (private) 1',
    reason: 'reads an `input_stream` the reader has',
    fails: 'The name `input_stream` could not be found.',
  },
]

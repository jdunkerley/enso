import type { ProjectStore } from '$/providers/openedProjects/project'
import type { NodeVisualizationConfiguration } from '$/providers/openedProjects/project/executionContext'
import { endedByStop } from '$/providers/openedProjects/project/stoppedEvaluation'
import type { ProjectNameStore } from '$/providers/openedProjects/projectNames'
import type { ToValue } from '$/utils/reactivity'
import { Ast } from '@/util/ast'
import { ProjectPath } from '@/util/projectPath'
import type { QualifiedName } from '@/util/qualifiedName'
import type { Opt } from 'enso-common/src/utilities/data/opt'
import { andThen, Err, Ok, type Result, unwrapOr } from 'enso-common/src/utilities/data/result'
import { computed, toRef } from 'vue'
import type { ExternalId } from 'ydoc-shared/yjsModel'
import * as z from 'zod'

export interface TableColumnsOptions {
  project: ProjectStore
  projectNames: ToValue<Opt<ProjectNameStore>>
  /** The table. */
  expressionId: ToValue<Opt<ExternalId>>
}
/** Returns the names of the columns in the table. */
export function useTableColumns(options: TableColumnsOptions) {
  const { project, projectNames, expressionId } = options

  const visConfig = useColumnNamesVisConfig({ project, projectNames, expressionId })

  const data = project.useVisualizationData(visConfig)
  return computed<string[] | undefined>((previous) => {
    // A Stop ended the query: the columns it had stay until the next run asks again.
    if (data.value != null && endedByStop(data.value)) return previous
    return unwrapOr(andThen(data.value, parseColumnNames), undefined)
  })
}

const COLUMNS_NAMES_SCHEMA = z.array(z.string())
const parseColumnNames = (data: unknown) =>
  resultFromZodResult(COLUMNS_NAMES_SCHEMA.safeParse(data))

function resultFromZodResult<T>(result: z.SafeParseReturnType<unknown, T>): Result<T> {
  return result.success ? Ok(result.data) : Err(result.error.issues[0]?.message)
}

interface ColumnNamesVisConfigOptions {
  project: ToValue<ProjectStore>
  projectNames: ToValue<Opt<ProjectNameStore>>
  expressionId: ToValue<Opt<ExternalId>>
}
function useColumnNamesVisConfig(options: ColumnNamesVisConfigOptions) {
  const project = toRef(options.project)
  const projectNames = toRef(options.projectNames)
  const expressionId = toRef(options.expressionId)

  const currentModule = computed(() =>
    projectNames.value?.serializeProjectPathForBackend(
      unwrapOr(project.value?.moduleProjectPath, undefined),
    ),
  )

  return computed((): NodeVisualizationConfiguration | undefined =>
    currentModule.value == null || expressionId.value == null ?
      undefined
    : {
        expressionId: expressionId.value,
        visualizationModule: currentModule.value,
        expression: COLUMNS_METHOD,
        positionalArgumentsExpressions: [],
      },
  )
}

const GET_COLUMNS_METHOD = 'column_names_json' as Ast.Identifier
const TABLE_VISUALIZATION_PATH = ProjectPath.create(
  'Standard.Visualization' as QualifiedName,
  'Table.Visualization' as QualifiedName,
)
/** `Standard.Visualization.Table.Visualization.column_names_json`. Exported for tests. */
export const COLUMNS_METHOD = {
  module: TABLE_VISUALIZATION_PATH,
  definedOnType: TABLE_VISUALIZATION_PATH,
  name: GET_COLUMNS_METHOD,
}

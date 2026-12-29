export type SearchQuery = {
  search?: string
  scope?: 'open' | 'all' | 'resolved'
  statusIds?: number[]
  handlerIds?: number[]
  reporterIds?: number[]
  categories?: string[]
  severityIds?: number[]
  priorityIds?: number[]
  resolutionIds?: number[]
  versions?: string[]
  targetVersions?: string[]
  fixedVersions?: string[]
  createdFrom?: string
  createdTo?: string
  updatedFrom?: string
  updatedTo?: string
  customFields?: { id: string; values: string[] }[]
  sort?: 'id' | 'last_updated' | 'date_submitted' | 'priority' | 'severity' | 'status'
  direction?: 'ASC' | 'DESC'
  savedFilterId?: string
  full?: boolean
}

export type Option = { id: string; name: string }
export type UserOption = Option & { login?: string }
export type SearchCatalog = {
  statuses: Option[]
  users: UserOption[]
  reporters: UserOption[]
  categories: string[]
  severities: Option[]
  priorities: Option[]
  resolutions: Option[]
  versions: string[]
  customFields: (Option & { choices: string[]; type?: string })[]
  filters: Option[]
  resolvedThreshold: number
}

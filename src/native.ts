import { invoke, Channel } from '@tauri-apps/api/core'
import type { Disk, Draft, Profile } from './types'

export const getRecord = async <T>(id: string, project: string | null = null): Promise<T | null> => {
  const data = await invoke<string | null>('get_record', { id, project })
  return data === null ? null : (JSON.parse(data) as T)
}
export const putRecord = (
  id: string,
  data: unknown,
  project: string | null = null,
  expected: string | null = null,
) => invoke<void>('put_record', { id, data: data === null ? null : JSON.stringify(data), project, expected })
const draftSnapshots = new WeakMap<Draft, string>()
export const recoveries = async () =>
  (await invoke<string[]>('drafts')).map((s) => {
    const draft = JSON.parse(s) as Draft
    draftSnapshots.set(draft, s)
    return draft
  })
export const claimDraft = (draft: Draft, nextId: string | null) =>
  invoke<boolean>('claim_draft', {
    id: draft.id,
    expected: draftSnapshots.get(draft) ?? JSON.stringify(draft),
    nextId,
  })
export const pick = (kind: 'project' | 'open' | 'save' | 'image' | 'reference' | 'skill', name?: string) =>
  invoke<string | null>('pick', { kind, name })
export const loadDoc = (path: string) => invoke<Disk>('load_doc', { path })
export const diskVersion = (path: string) => invoke<string | null>('file_version', { path })
export const writeDoc = (path: string, content: string, bom: boolean, expected: string | null) =>
  invoke<string>('save_doc', { path, content, bom, expected })
export const filesIn = (root: string) => invoke<string[]>('project_files', { root })
export const readFile = (path: string, project: string | null = null) =>
  invoke<string>('reference', { path, project })
export const imageUrl = (doc: string | null, relative: string) =>
  invoke<string>('image_url', { doc, relative })
export const addImage = (doc: string | null, source: string | null, data: string | null, ext: string) =>
  invoke<string>('add_image', { doc, source, data, ext })
export const credential = (profile: Profile, key: string | null) =>
  invoke<void>('credential', { profile, key })
export const cancel = (id: string) => invoke<void>('cancel', { id })
export type ChatLine = { role: 'user' | 'assistant' | 'system'; content: string }
export async function request<T extends string | string[]>(
  id: string,
  profile: Profile,
  kind: 'generate' | 'test' | 'models' | 'review',
  messages?: ChatLine[],
  onText?: (part: string) => void,
  key?: string,
) {
  const stream = new Channel<string>()
  stream.onmessage = (s) => onText?.(s)
  return invoke<T>('model_request', { id, request: { profile, kind, messages, key }, stream })
}

import { Session } from './session'
import { Assistant } from './assistant'
export const s = new Session()
export const ai = new Assistant(s)

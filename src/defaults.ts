import type { Settings, Skill } from './types'

export const builtins: Skill[] = [
  {
    id: 'polish',
    builtin: true,
    action: 'polish',
    name: '学术润色',
    description: '精简措辞，保留原意与术语',
    instructions:
      '逐条指出表述、语法或拼写问题，优先选择最小必要改动。保留科学含义、研究对象、限定语和术语。',
  },
  {
    id: 'review',
    builtin: true,
    action: 'review',
    name: '论证审阅',
    description: '检查证据与结论是否一致',
    instructions: '核对手头证据、研究设计和结论的强度。用批注提问，解释需要核对的依据，不改写正文。',
  },
  {
    id: 'reply',
    builtin: true,
    action: 'reply',
    name: '回复批注',
    description: '逐条跟进未解决的讨论',
    instructions: '针对讨论串中尚未解决的问题提供简要、可核实的回答。明确缺失的证据。',
  },
]
export const initialSettings = (): Settings => ({
  profiles: [],
  language: '中文',
  active: '',
  skills: builtins,
  nearby: true,
})
export const services = [
  { name: 'Qwen', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
  { name: 'Kimi', url: 'https://api.moonshot.cn/v1' },
  { name: 'OpenAI', url: 'https://api.openai.com/v1' },
  { name: 'Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  { name: '自定义', url: '' },
]

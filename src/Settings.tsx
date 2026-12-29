import { useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  Copy,
  Download,
  Eye,
  EyeOff,
  Feather,
  KeyRound,
  LoaderCircle,
  MessageSquareReply,
  Plug,
  Plus,
  RefreshCw,
  SearchCheck,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { s, ai } from './app'
import { Icon, Modal } from './ui'
import { services } from './defaults'
import { cancel, credential, request, pick, readFile } from './native'
import { importSkill } from './files'
import { uid } from './types'
import type { Profile, Skill } from './types'

export const skillIcon = (v: string) =>
  v === 'review' ? SearchCheck : v === 'polish' ? Feather : v === 'reply' ? MessageSquareReply : Sparkles
const fresh = (): Profile => ({ id: uid(), ...services[0], model: '', models: [], stream: true })
function serviceAddress(value: string) {
  try {
    return new URL(value.trim()).href.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')
  } catch {
    return value.trim()
  }
}
export function Settings() {
  const [v, setV] = useState<Profile>(() => s.profile ?? fresh())
  const [language, setLanguage] = useState(s.settings.language)
  const [nearby, setNearby] = useState(s.settings.nearby)
  const [key, setKey] = useState('')
  const [visible, setVisible] = useState(false)
  const [custom, setCustom] = useState(!services.slice(0, -1).some((p) => p.url === v.url))
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [ok, setOk] = useState(false)
  const [list, setList] = useState(false)
  const [skills, setSkills] = useState(false)
  const pending = useRef('')
  const original = s.settings.profiles.find((p) => p.id === v.id)
  const saved = original && serviceAddress(original.url) === serviceAddress(v.url)
  const form = (patch: Partial<Profile>) => {
    setV({ ...v, ...patch })
    setNotice('')
  }
  const choose = (p: Profile) => {
    setV(p)
    setCustom(!services.slice(0, -1).some((x) => x.url === p.url))
    setNotice('')
    setKey('')
    setVisible(false)
    setList(false)
  }
  const stop = () => {
    if (!pending.current) return
    s.task(cancel(pending.current))
    pending.current = ''
    setBusy('')
  }
  const close = () => {
    if (!busy || pending.current) {
      stop()
      s.modal = null
      s.update()
    }
  }
  async function act(kind: 'test' | 'models' | 'save' | 'remove') {
    if (busy) return
    const id = kind === 'test' || kind === 'models' ? uid() : ''
    pending.current = id
    setNotice('')
    setBusy(kind)
    setOk(false)
    try {
      const profile = { ...v, url: serviceAddress(v.url), model: v.model.trim(), name: v.name.trim() }
      if (kind === 'remove') {
        if ((await s.ask('删除此配置？', '将同时移除保存在本机的密钥。', ['删除', '取消'])) === '删除') {
          if (original) await credential(original, null)
          const profiles = s.settings.profiles.filter((p) => p.id !== v.id)
          const next = profiles.find((p) => p.id === s.settings.active) ?? profiles[0]
          await s.setSettings({ ...s.settings, profiles, active: next?.id ?? '' })
          choose(next ?? fresh())
        }
        return
      }
      const onlyPreferences = kind === 'save' && !original && !key && !v.model
      if (!onlyPreferences) {
        if (!profile.name || !profile.url) throw new Error('请填写服务名称和 API 地址')
        if (!key.trim() && !saved) throw new Error('请填写当前地址的 API Key')
        if (!profile.model && kind !== 'models') throw new Error('请填写或选择模型')
      }
      if (kind === 'save') {
        if (onlyPreferences) await s.setSettings({ ...s.settings, language, nearby })
        else {
          if (key.trim()) await credential(profile, key)
          const profiles = original
            ? s.settings.profiles.map((p) => (p.id === v.id ? profile : p))
            : [...s.settings.profiles, profile]
          await s.setSettings({ ...s.settings, language, nearby, profiles, active: v.id })
          if (original && !saved) await credential(original, null)
        }
        close()
        s.notify('设置已保存')
      } else if (kind === 'models') {
        const models = await request<string[]>(id, profile, kind, undefined, undefined, key)
        if (pending.current !== id) return
        form({ models })
        setList(true)
        setOk(true)
        setNotice('已获取 ' + models.length + ' 个模型')
      } else {
        await request<string>(id, profile, kind, undefined, undefined, key)
        if (pending.current !== id) return
        setOk(true)
        setNotice('连接成功')
      }
    } catch (e) {
      if (pending.current === id)
        setNotice(String(e).replace(/^Error: /, '') + (kind === 'models' ? '，可手动填写模型名' : ''))
    } finally {
      if (pending.current === id) {
        pending.current = ''
        setBusy('')
      }
    }
  }
  return (
    <>
      <Modal title="设置" onClose={close} cls="settings">
        <div className="dialog-body" inert={!!busy}>
          <div className="row setting-title">
            <h3 className="grow">模型服务</h3>
            {!!s.settings.profiles.length && (
              <>
                <select
                  aria-label="已保存的服务"
                  value={v.id}
                  onChange={(e) => choose(s.settings.profiles.find((p) => p.id === e.target.value)!)}
                >
                  {!original && <option value={v.id}>新服务</option>}
                  {s.settings.profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} · {p.model}
                    </option>
                  ))}
                </select>
                <Icon label="新增服务" icon={Plus} onClick={() => choose(fresh())} />
                {original && <Icon label="删除服务" icon={Trash2} onClick={() => void act('remove')} />}
              </>
            )}
          </div>
          <div className="provider-options">
            {services.map((service, i) => (
              <button
                key={service.name}
                className={(custom ? i === 4 : service.url === v.url) ? 'pressed' : ''}
                onClick={() => {
                  if (i === 4 ? custom : v.url === service.url) return
                  const found = original && s.settings.profiles.find((p) => p.url === service.url)
                  choose(found || { ...fresh(), name: i === 4 ? '' : service.name, url: service.url })
                }}
              >
                {service.name}
              </button>
            ))}
          </div>
          <div className="form-grid">
            <label>
              服务名称
              <input value={v.name} onChange={(e) => form({ name: e.target.value })} placeholder="服务名称" />
            </label>
            <label>
              API 地址
              <input
                value={v.url}
                title={v.url}
                spellCheck={false}
                onChange={(e) => {
                  setCustom(true)
                  form({ url: e.target.value, models: [] })
                }}
                placeholder="https://…/v1"
              />
            </label>
          </div>
          <label>
            API Key
            <div className="input-wrap">
              <KeyRound />
              <input
                type={visible ? 'text' : 'password'}
                value={key}
                placeholder={saved ? '••••••••　已保存，留空保持不变' : '输入密钥'}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setKey(e.target.value)}
              />
              <Icon
                icon={visible ? EyeOff : Eye}
                label={visible ? '隐藏密钥' : '显示本次输入'}
                onClick={() => setVisible(!visible)}
              />
            </div>
          </label>
          <div className="model-field">
            <label>模型名称</label>
            <div className="row">
              <div className="input-wrap grow">
                <input
                  aria-label="模型名称"
                  value={v.model}
                  onChange={(e) => {
                    form({ model: e.target.value })
                    setList(false)
                  }}
                  spellCheck={false}
                  placeholder="手动填写或从列表选择"
                />
                {v.models.length > 0 && (
                  <Icon label="选择模型" icon={ChevronDown} onClick={() => setList(!list)} />
                )}
              </div>
              <button className="secondary" onClick={() => void act('models')} disabled={!!busy}>
                {busy === 'models' ? <LoaderCircle className="spin" /> : <RefreshCw />}获取模型列表
              </button>
            </div>
            {list && (
              <div className="model-list">
                {v.models.map((model) => (
                  <button
                    key={model}
                    onClick={() => {
                      form({ model })
                      setList(false)
                    }}
                  >
                    {model}
                    {model === v.model && <Check />}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="row test-line">
            <details className="advanced grow">
              <summary>高级</summary>
              <div className="row">
                <label className="row">
                  <input
                    type="checkbox"
                    checked={v.stream}
                    onChange={(e) => form({ stream: e.target.checked })}
                  />
                  流式响应
                </label>
                <label
                  className="row grow"
                  title="论证审阅时允许模型按需读取本次已选资料。需要服务支持工具调用。"
                >
                  <input
                    type="checkbox"
                    checked={!!v.tools}
                    onChange={(e) => form({ tools: e.target.checked })}
                  />
                  工具审阅
                </label>
              </div>
            </details>
            <button
              disabled={!!busy}
              title="仅发送连接测试，不包含稿件"
              className="green"
              onClick={() => void act('test')}
            >
              {busy === 'test' ? <LoaderCircle className="spin" /> : <Plug />}测试连接
            </button>
          </div>
          {notice && (
            <p className={ok ? 'green' : 'warning'} role="status">
              {notice}
            </p>
          )}
          <hr />
          <h3>写作偏好</h3>
          <div className="row pref">
            <span className="grow">
              AI 回复语言<small>润色保留原文语言</small>
            </span>
            <select aria-label="AI 回复语言" value={language} onChange={(e) => setLanguage(e.target.value)}>
              {['中文', 'English', '日本語', '한국어', 'Français', 'Deutsch', 'Español'].map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          </div>
          <label className="row pref">
            <span className="grow">
              选段润色时参考邻段<small>附带本节标题和前后各一段</small>
            </span>
            <input type="checkbox" checked={nearby} onChange={(e) => setNearby(e.target.checked)} />
          </label>
          <button className="green manage" onClick={() => setSkills(true)}>
            <Sparkles />
            管理技能
          </button>
        </div>
        <div className="dialog-actions">
          <button className="primary" disabled={!!busy || !!ai.job} onClick={() => void act('save')}>
            保存设置
          </button>
          {busy === 'test' || busy === 'models' ? (
            <button onClick={stop}>取消请求</button>
          ) : (
            <button disabled={!!busy} onClick={close}>
              取消
            </button>
          )}
        </div>
      </Modal>
      {skills && <Skills onClose={() => setSkills(false)} />}
    </>
  )
}
export function Skills({ onClose }: { onClose?: () => void }) {
  const [skills, setSkills] = useState(s.settings.skills)
  const [value, setValue] = useState(skills[0])
  const [message, setMessage] = useState('')
  const close = () => {
    if (onClose) onClose()
    else {
      s.modal = null
      s.update()
    }
  }
  const set = (v: Skill) => {
    setValue(v)
    setSkills(skills.map((a) => (a.id === v.id ? v : a)))
  }
  const append = (v: Skill) => {
    setSkills([...skills, v])
    setValue(v)
  }
  const add = async () => {
    try {
      const path = await pick('skill')
      if (path) append(importSkill(await readFile(path), path))
    } catch (e) {
      setMessage(String(e))
    }
  }
  return (
    <Modal title="管理技能" onClose={close} cls="skills">
      <div className="dialog-body">
        <div className="row">
          <select
            className="grow"
            value={value.id}
            onChange={(e) => setValue(skills.find((x) => x.id === e.target.value)!)}
          >
            {skills.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
                {v.disabled ? ' · 已停用' : ''}
              </option>
            ))}
          </select>
          <button onClick={() => void add()}>
            <Download />
            导入 SKILL.md
          </button>
        </div>
        {message && <p className="warning">{message}</p>}
        <div className="row pref">
          <label className="row grow">
            <input
              type="checkbox"
              checked={!value.disabled}
              onChange={() => set({ ...value, disabled: !value.disabled })}
            />
            启用
          </label>
          <button onClick={() => append({ ...value, builtin: false, id: uid(), name: value.name + ' 副本' })}>
            <Copy />
            编辑副本
          </button>
          {!value.builtin && (
            <Icon
              label="移除技能"
              icon={Trash2}
              onClick={() => {
                setSkills(skills.filter((v) => v.id !== value.id))
                setValue(skills[0])
              }}
            />
          )}
        </div>
        <label>
          名称
          <input
            readOnly={value.builtin}
            value={value.name}
            onChange={(e) => set({ ...value, name: e.target.value })}
          />
        </label>
        <label>
          说明
          <input
            readOnly={value.builtin}
            value={value.description}
            onChange={(e) => set({ ...value, description: e.target.value })}
          />
        </label>
        <label>
          指令
          <textarea
            readOnly={value.builtin}
            value={value.instructions}
            rows={7}
            onChange={(e) => set({ ...value, instructions: e.target.value })}
          />
        </label>
        <div className="row pref">
          <span className="grow">输出方式</span>
          <select
            disabled={value.builtin}
            value={value.action}
            onChange={(e) => set({ ...value, action: e.target.value as Skill['action'] })}
          >
            <option value="chat">对话</option>
            <option value="polish">润色建议</option>
            <option value="review">批注</option>
            <option value="reply">回复批注</option>
          </select>
        </div>
      </div>
      <div className="dialog-actions">
        <button
          className="primary"
          disabled={skills.some((v) => !v.name.trim() || !v.instructions.trim())}
          onClick={() => s.task(s.setSettings({ ...s.settings, skills }).then(close))}
        >
          保存
        </button>
        <button onClick={close}>取消</button>
      </div>
    </Modal>
  )
}

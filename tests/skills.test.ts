import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { listSkillsIn } from '../src/main/skills'

const dirs: string[] = []
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'ouro-skills-'))
  dirs.push(d)
  return d
}
const file = (p: string, text: string): void => {
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, text)
}

describe('listSkillsIn', () => {
  it('collects built-ins, user and project commands and skills, and plugin skills as plugin:name', () => {
    const configDir = tmp()
    const cwd = tmp()
    const plugin = join(tmp(), 'ecc', '2.2.1')
    file(join(configDir, 'commands', 'ship.md'), '---\ndescription: "Ship it"\n---\nbody')
    file(join(configDir, 'skills', 'aside-browser', 'SKILL.md'), '---\nname: aside-browser\nversion: 3\ndescription: Read when you need a browser.\n---\n')
    file(join(configDir, 'skills', 'noname', 'SKILL.md'), '# no frontmatter')
    file(join(cwd, '.claude', 'commands', 'nested', 'deploy.md'), '---\ndescription: >\n  folded\n---\n')
    file(join(plugin, 'skills', 'code-review', 'SKILL.md'), '---\nname: code-review\ndescription: Review the diff\n---\n')
    file(join(plugin, 'commands', 'checkpoint.md'), 'no frontmatter')
    file(join(configDir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'ecc@ecc': [{ installPath: plugin }], 'gone@x': [{ installPath: join(plugin, 'missing') }] } }))
    const list = listSkillsIn({ configDir, cwd })
    const by = Object.fromEntries(list.map((s) => [s.name, s]))
    expect(by['help']).toMatchObject({ source: 'builtin' })
    expect(by['code-review']).toMatchObject({ source: 'builtin' }) // Claude Code's bundled review skill has no file on disk
    expect(by['ship']).toEqual({ name: 'ship', description: 'Ship it', source: 'user' })
    expect(by['aside-browser']).toEqual({ name: 'aside-browser', description: 'Read when you need a browser.', source: 'user' })
    expect(by['noname']).toEqual({ name: 'noname', description: undefined, source: 'user' })
    expect(by['deploy']).toEqual({ name: 'deploy', description: undefined, source: 'project' })
    expect(by['ecc:code-review']).toEqual({ name: 'ecc:code-review', description: 'Review the diff', source: 'plugin' })
    expect(by['ecc:checkpoint']).toMatchObject({ source: 'plugin' })
    expect(list.map((s) => s.name)).toEqual([...list.map((s) => s.name)].sort((a, b) => a.localeCompare(b)))
  })

  it('a command on disk with a built-in name is listed as what it is, not as the built-in', () => {
    const configDir = tmp()
    const cwd = tmp()
    file(join(cwd, '.claude', 'commands', 'code-review.md'), '---\ndescription: "This repo\'s own review"\n---\nbody')
    const list = listSkillsIn({ configDir, cwd })
    expect(list.filter((s) => s.name === 'code-review')).toEqual([{ name: 'code-review', description: "This repo's own review", source: 'project' }])
    expect(list.find((s) => s.name === 'help')).toMatchObject({ source: 'builtin' })
  })

  it("reads the skill paths a plugin's manifest names: skill folders, folders of them, the string form; never outside the plugin", () => {
    const configDir = tmp()
    const base = tmp()
    // the mattpocock-skills layout: skills grouped one level down, some groups the manifest leaves out
    const mp = join(base, 'mp', '1.3.2')
    file(join(mp, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'mattpocock-skills', skills: ['./skills/engineering/to-tickets', './skills/engineering/tdd', './skills/productivity', '../outside', '/abs/elsewhere', 42] }))
    file(join(mp, 'skills', 'engineering', 'to-tickets', 'SKILL.md'), '---\nname: to-tickets\ndescription: Break a plan into tickets\n---\n')
    file(join(mp, 'skills', 'engineering', 'tdd', 'SKILL.md'), '# no frontmatter: the folder name is the name')
    file(join(mp, 'skills', 'engineering', 'unlisted', 'SKILL.md'), '---\nname: unlisted\n---\n')
    file(join(mp, 'skills', 'productivity', 'grill-me', 'SKILL.md'), '---\nname: grill-me\ndescription: Grill me\n---\n')
    file(join(mp, 'skills', 'deprecated', 'old', 'SKILL.md'), '---\nname: old\n---\n')
    file(join(base, 'mp', 'outside', 'SKILL.md'), '---\nname: escaped\n---\n')
    // the string form, next to the default skills/ folder that is still read
    const one = join(base, 'one', '1.0.0')
    file(join(one, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'one', skills: './extra' }))
    file(join(one, 'extra', 'alpha', 'SKILL.md'), '---\nname: alpha\n---\n')
    file(join(one, 'skills', 'beta', 'SKILL.md'), '---\nname: beta\n---\n')
    // a broken manifest: only the default folder
    const bad = join(base, 'bad', '1.0.0')
    file(join(bad, '.claude-plugin', 'plugin.json'), '{ not json')
    file(join(bad, 'skills', 'gamma', 'SKILL.md'), '---\nname: gamma\n---\n')
    file(join(configDir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'mattpocock-skills@mp': [{ installPath: mp }], 'one@x': [{ installPath: one }], 'bad@x': [{ installPath: bad }] } }))
    const names = listSkillsIn({ configDir, cwd: '' })
      .filter((s) => s.source === 'plugin')
      .map((s) => s.name)
    expect(names).toEqual(['bad:gamma', 'mattpocock-skills:grill-me', 'mattpocock-skills:tdd', 'mattpocock-skills:to-tickets', 'one:alpha', 'one:beta'])
    expect(listSkillsIn({ configDir, cwd: '' }).find((s) => s.name === 'mattpocock-skills:to-tickets')?.description).toBe('Break a plan into tickets')
  })

  it('a manifest path that is a file costs only that entry, not the plugins after it', () => {
    const configDir = tmp()
    const base = tmp()
    const first = join(base, 'first', '1.0.0')
    file(join(first, '.claude-plugin', 'plugin.json'), JSON.stringify({ skills: ['./README.md', './more'] }))
    file(join(first, 'README.md'), '# not a folder')
    file(join(first, 'more', 'delta', 'SKILL.md'), '---\nname: delta\n---\n')
    const second = join(base, 'second', '1.0.0')
    file(join(second, 'skills', 'eps', 'SKILL.md'), '---\nname: eps\n---\n')
    file(join(configDir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'first@x': [{ installPath: first }], 'second@x': [{ installPath: second }] } }))
    const names = listSkillsIn({ configDir, cwd: '' })
      .filter((s) => s.source === 'plugin')
      .map((s) => s.name)
    expect(names).toEqual(['first:delta', 'second:eps'])
  })

  it('a skills or commands path that is a file is passed over, not thrown', () => {
    const configDir = tmp()
    file(join(configDir, 'skills'), 'a file, not the skills folder')
    file(join(configDir, 'commands'), 'a file, not the commands folder')
    expect(listSkillsIn({ configDir, cwd: '' }).every((s) => s.source === 'builtin')).toBe(true)
  })

  it('copes with an empty config dir and no cwd', () => {
    const list = listSkillsIn({ configDir: tmp(), cwd: '' })
    expect(list.every((s) => s.source === 'builtin')).toBe(true)
    expect(list.length).toBeGreaterThan(5)
  })
})

import { describe, expect, it } from 'vitest'
import { commandChangedFiles, shellWords } from '../src'

// BL-188: files a shell command changes, read from the text only
const D = '/w/proj'
const f = (cmd: string, cwd = D) => commandChangedFiles(cmd, cwd)

describe('commandChangedFiles', () => {
  it('sed -i (GNU, BSD suffix, -e scripts) and plain sed', () => {
    expect(f("sed -i 's/a/b/' src/a.ts src/b.ts")).toEqual([`${D}/src/a.ts`, `${D}/src/b.ts`])
    expect(f("sed -i '' 's/a/b/' src/a.ts")).toEqual([`${D}/src/a.ts`])
    expect(f("sed -i.bak -e 's/a/b/' -e 's/c/d/' x.txt")).toEqual([`${D}/x.txt`])
    expect(f("sed -Ei 's/a/b/' x.txt")).toEqual([`${D}/x.txt`])
    expect(f("sed --in-place=.orig 's/a/b/' y.txt")).toEqual([`${D}/y.txt`])
    expect(f("sed -n '1,20p' src/a.ts")).toEqual([])
    expect(f("perl -pi -e 's/a/b/g' lib/x.pl")).toEqual([`${D}/lib/x.pl`])
  })
  it('redirects, tee and here-documents', () => {
    expect(f('echo hi > notes.md')).toEqual([`${D}/notes.md`])
    expect(f('echo hi >> notes.md 2>&1')).toEqual([`${D}/notes.md`])
    expect(f('pnpm test > /dev/null 2>&1 && echo ok')).toEqual([])
    expect(f('pnpm build 2> build.log')).toEqual([`${D}/build.log`])
    expect(f('cat out.txt | tee -a log.txt copy.txt')).toEqual([`${D}/log.txt`, `${D}/copy.txt`])
    const heredoc = "cat > src/config.ts <<'EOF'\nexport const x = 1 > 0\nrm -rf everything\nEOF\nrm old.ts"
    expect(f(heredoc)).toEqual([`${D}/src/config.ts`, `${D}/old.ts`])
    expect(f('cat <<-END > a.txt\n\tmv b c\n\tEND')).toEqual([`${D}/a.txt`])
  })
  it('mv, cp, rm, touch, truncate, patch, prettier', () => {
    expect(f('mv src/old.ts src/new.ts')).toEqual([`${D}/src/old.ts`, `${D}/src/new.ts`])
    expect(f('cp a.ts b.ts')).toEqual([`${D}/b.ts`])
    expect(f('cp a.ts b.ts dist/')).toEqual([`${D}/dist/a.ts`, `${D}/dist/b.ts`])
    expect(f('rm -f tmp/a.json -- -weird')).toEqual([`${D}/tmp/a.json`, `${D}/-weird`])
    expect(f('touch -d yesterday stamp')).toEqual([`${D}/stamp`])
    expect(f('truncate -s 0 big.log')).toEqual([`${D}/big.log`])
    expect(f('patch src/a.ts < fix.diff')).toEqual([`${D}/src/a.ts`])
    expect(f('patch -p1 < fix.diff')).toEqual([])
    expect(f('npx prettier --write src/a.ts src/b.ts')).toEqual([`${D}/src/a.ts`, `${D}/src/b.ts`])
    expect(f('npx prettier --check src/a.ts')).toEqual([])
  })
  it('git: checkout --, restore, rm, mv, -C; not branches or apply', () => {
    expect(f('git checkout -- src/a.ts')).toEqual([`${D}/src/a.ts`])
    expect(f('git checkout main -- src/a.ts src/b.ts')).toEqual([`${D}/src/a.ts`, `${D}/src/b.ts`])
    expect(f('git checkout main')).toEqual([])
    expect(f('git restore --staged src/a.ts')).toEqual([`${D}/src/a.ts`])
    expect(f('git restore --source HEAD~1 src/a.ts')).toEqual([`${D}/src/a.ts`])
    expect(f('git rm -r --cached old')).toEqual([`${D}/old`])
    expect(f('git -C packages/core mv a.ts b.ts && touch c')).toEqual([`${D}/packages/core/a.ts`, `${D}/packages/core/b.ts`, `${D}/c`])
    expect(f('git apply fix.diff && git reset --hard')).toEqual([])
  })
  it('cd moves the folder; subshells put it back; unknown folders stop relative paths', () => {
    expect(f('cd packages/core && rm dist/x.js')).toEqual([`${D}/packages/core/dist/x.js`])
    expect(f('(cd sub && touch a) && touch b')).toEqual([`${D}/sub/a`, `${D}/b`])
    expect(f('cd "$DIR" && rm a.ts && rm /tmp/abs.txt')).toEqual(['/tmp/abs.txt'])
    expect(f('cd && rm a')).toEqual([])
    expect(f('cd /other; rm z')).toEqual(['/other/z'])
  })
  it('leaves out words it cannot know: variables, globs, ~, command substitution', () => {
    expect(f('rm $FILE src/*.ts ~/x "$(pwd)/y" `ls` keep.ts')).toEqual([`${D}/keep.ts`])
    expect(f('rm "with space.ts" \'q.ts\'')).toEqual([`${D}/with space.ts`, `${D}/q.ts`])
    expect(f('FOO=1 sudo rm -rf build')).toEqual([`${D}/build`])
    expect(f('pnpm test')).toEqual([])
    expect(f('python -c "open(\'x\',\'w\')"')).toEqual([])
    expect(f('# rm everything\nls')).toEqual([])
    expect(f('rm a.ts b.ts && rm a.ts')).toEqual([`${D}/a.ts`, `${D}/b.ts`])
  })
  it('splits words like bash', () => {
    expect(shellWords('a "b c" d\\ e').map((w) => w.text)).toEqual(['a', 'b c', 'd e'])
    expect(shellWords('x&&y').map((w) => w.op ?? w.text)).toEqual(['x', '&&', 'y'])
  })
})

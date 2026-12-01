import type { EngineInterface, Register } from 'claude-code'

const MIN = 60_000
const FOREVER = 8_640_000_000_000_000
const SETUP_LINE =
  'echo "$USER ALL=(root) NOPASSWD: /usr/bin/pmset -a disablesleep 0, /usr/bin/pmset -a disablesleep 1" | sudo tee /etc/sudoers.d/stay-awake >/dev/null && sudo chmod 440 /etc/sudoers.d/stay-awake'

const HELP = [
  '/awake              show what the Mac is doing now',
  '/awake snooze 30m   let the Mac sleep for a while (15m, 30m, 1h, 2h ...)',
  '/awake off          let the Mac sleep until you say /awake on',
  '/awake on           back to normal: awake while jobs run',
  '/awake for 2h       stay awake that long, jobs or no jobs',
  '/awake lid on       keep going with the lid closed (off | plugged = only when plugged in)',
  '/awake battery off  only keep awake when plugged in (on = on battery too)',
  '/awake battery 30   on battery, let the Mac sleep below 30%',
  '/awake lid-setup    one-time setup for lid-closed mode',
  'What you set here wins over /config. Screen and timing options are in /config under stay-awake.',
].join('\n')

type Holder = { key: string; isStopped: boolean }

function asNumber(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)

  return Number.isFinite(n) ? n : fallback
}

/** "30m", "2h", "1.5 hours", "45" (minutes) to milliseconds; undefined if not a time. */
function parseDuration(text: string): number | undefined {
  const m = /^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?)?$/i.exec(
    text.trim(),
  )
  if (!m) return undefined
  const amount = Number(m[1])
  if (!(amount > 0)) return undefined
  const isHours = (m[2] ?? 'm').toLowerCase().startsWith('h')

  return Math.round(amount * (isHours ? 60 : 1) * MIN)
}

function span(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / MIN))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60

  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

let when = 'always'
let lidMode = 'never'
let batteryFloor = 20
let lingerMs = 5 * MIN
let maxBackgroundMs = 4 * 60 * MIN
let keepScreenOn = false

// Running turns (the main one, subagents'), by id, with when each began.
const turns = new Map<string, number>()
let backgroundCount = 0
let backgroundSince = 0
let lingerUntil = 0
let holder: Holder | undefined
let isMac = false
let claudePid = ''
let lidCheck: { at: number; isAllowed: boolean } | undefined
let summary = 'Not started yet.'
let queue: Promise<void> = Promise.resolve()

/** The lid and battery choices: what /awake set, else what /config holds. */
async function readChoices($: EngineInterface) {
  const lid = await $.store.get('lid')
  const power = await $.store.get('when')

  return {
    lid: typeof lid === 'string' ? lid : lidMode,
    when: typeof power === 'string' ? power : when,
    floor: asNumber(await $.store.get('batteryFloor'), batteryFloor),
  }
}

async function describeChoices($: EngineInterface) {
  const now = await readChoices($)
  const lid =
    now.lid === 'always'
      ? 'on'
      : now.lid === 'plugged-in'
        ? 'only when plugged in'
        : 'off'
  const battery =
    now.when === 'plugged-in'
      ? 'off (plugged in only)'
      : now.when === 'battery'
        ? 'battery only'
        : 'on'
  const floor = now.when === 'plugged-in' || now.floor <= 0 ? '' : `, down to ${now.floor}%`

  return `Lid closed: ${lid}  |  On battery: ${battery}${floor}`
}

async function readPower($: EngineInterface) {
  const { stdout } = await $.process.run(['/usr/bin/pmset', '-g', 'batt'])
  const percent = /(\d+)%/.exec(stdout)

  return {
    isPluggedIn: !stdout.includes('Battery Power'),
    percent: percent ? Number(percent[1]) : undefined,
  }
}

async function isLidAllowed($: EngineInterface, now: number) {
  if (lidCheck && now - lidCheck.at < 5 * MIN) return lidCheck.isAllowed
  const { exitCode } = await $.process.run([
    '/usr/bin/sudo',
    '-n',
    '-l',
    '/usr/bin/pmset',
    '-a',
    'disablesleep',
    '1',
  ])
  lidCheck = { at: now, isAllowed: exitCode === 0 }

  return lidCheck.isAllowed
}

function release() {
  if (holder) holder.isStopped = true
  holder = undefined
}

function hold($: EngineInterface, key: string, isLid: boolean) {
  if (holder?.key === key) return
  release()
  const mine: Holder = { key, isStopped: false }
  holder = mine
  void (async () => {
    try {
      const child = $.process.spawn({
        argv: [
          '/bin/sh',
          `${$.plugin.root}/scripts/hold.sh`,
          'hold',
          isLid ? '1' : '0',
          keepScreenOn ? '1' : '0',
          claudePid,
        ],
      })
      // The script writes a heartbeat every few seconds; leaving the loop
      // ends the script, which lets the Mac sleep again.
      for await (const _ of child) if (mine.isStopped) break
    } catch {
      // could not start: the next check tries again
    } finally {
      if (holder === mine) holder = undefined
    }
  })()
}

async function check($: EngineInterface) {
  if (!isMac) return
  const now = await $.clock.now()
  for (const [id, at] of turns) if (now - at > 6 * 60 * MIN) turns.delete(id)
  const hasBackground =
    backgroundCount > 0 && now - backgroundSince < maxBackgroundMs
  const isBusy = turns.size > 0 || hasBackground
  if (isBusy) lingerUntil = now + lingerMs

  const snoozeUntil = asNumber(await $.store.get('snoozeUntil'), 0)
  const forceUntil = asNumber(await $.store.get('forceUntil'), 0)

  if (now < snoozeUntil) {
    release()
    summary =
      snoozeUntil >= FOREVER
        ? 'Off: the Mac may sleep. /awake on turns it back on.'
        : `Snoozed: the Mac may sleep for ${span(snoozeUntil - now)} more.`
    $.ui.status(
      snoozeUntil >= FOREVER
        ? 'stay-awake off'
        : `stay-awake snoozed ${span(snoozeUntil - now)}`,
    )

    return
  }

  const why =
    now < forceUntil
      ? `timer, ${span(forceUntil - now)} left`
      : turns.size > 0
        ? 'a job is running'
        : hasBackground
          ? `${backgroundCount} background job${backgroundCount === 1 ? '' : 's'}`
          : now < lingerUntil
            ? `jobs finished, ${span(lingerUntil - now)} more`
            : undefined

  if (why === undefined) {
    release()
    summary = 'No jobs running: the Mac may sleep as usual.'
    $.ui.status(undefined)

    return
  }

  const power = await readPower($)
  const choice = await readChoices($)
  const blocked =
    choice.when === 'plugged-in' && !power.isPluggedIn
      ? 'on battery, and set to plugged-in only'
      : choice.when === 'battery' && power.isPluggedIn
        ? 'plugged in, and set to battery only'
        : !power.isPluggedIn &&
            power.percent !== undefined &&
            power.percent < choice.floor
          ? `battery at ${power.percent}%, under the ${choice.floor}% floor`
          : undefined

  if (blocked !== undefined) {
    release()
    summary = `Not keeping the Mac awake: ${blocked}.`
    $.ui.status(undefined)

    return
  }

  const wantsLid =
    choice.lid === 'always' || (choice.lid === 'plugged-in' && power.isPluggedIn)
  const isLid = wantsLid && (await isLidAllowed($, now))
  hold($, `${isLid ? 'lid' : 'open'}`, isLid)

  const lidNote = isLid
    ? ', lid closed too'
    : wantsLid
      ? ' (lid-closed mode needs /awake lid-setup)'
      : ''
  summary = `Keeping the Mac awake: ${why}${lidNote}.`
  $.ui.status(`Mac kept awake: ${why}${isLid ? ' + lid closed' : ''}`)
}

// One check at a time, in order.
function sync($: EngineInterface): Promise<void> {
  queue = queue.then(() => check($)).catch(() => {})

  return queue
}

export const register: Register = (on, options) => {
  when = String(options.when ?? 'always')
  lidMode = String(options.lidClosed ?? 'never')
  batteryFloor = asNumber(options.batteryFloor, 20)
  lingerMs = Math.max(0, asNumber(options.lingerMinutes, 5)) * MIN
  maxBackgroundMs =
    Math.max(0, asNumber(options.maxBackgroundHours, 4)) * 60 * MIN
  keepScreenOn = options.keepScreenOn === true


  on('session.start', async ($, e, next) => {
    const started = await next(e)
    const info = await $.session.info()
    isMac = info.platform === 'macos' && info.isHosted !== true
    await $.command.register({
      name: 'awake',
      description: 'Keep the Mac awake while jobs run: status, snooze, timer',
      argumentHint: '[snooze 30m | off | on | for 2h | lid on/off | battery on/off/30]',
    })
    if (!isMac) {
      summary = 'stay-awake only works on a Mac.'

      return started
    }
    claudePid = (await $.process.hookEnv()).CLAUDE_PID ?? ''
    // Undo a lid hold that a crashed session left switched on.
    void $.process
      .run(['/bin/sh', `${$.plugin.root}/scripts/hold.sh`, 'sweep'])
      .catch(() => {})
    $.clock.every(30_000, () => void sync($))
    void sync($)

    return started
  })

  on('turn.start', async ($, e, next) => {
    turns.set(e.turnId, await $.clock.now())
    void sync($)

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    turns.delete(e.turnId)
    void sync($)

    return done
  })

  // Claude stopping tells us which background jobs are still going.
  on('classic.Stop', async ($, e, next) => {
    const live = (e.background_tasks ?? []).filter(
      task => !/complete|fail|kill|stop|cancel|done/i.test(task.status),
    )
    if (live.length > 0 && backgroundCount === 0) {
      backgroundSince = await $.clock.now()
    }
    backgroundCount = live.length
    void sync($)

    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (e.reason !== 'clear') release()

    return next(e)
  })

  on('command.run', { command: 'awake' }, async ($, e) => {
    if (!isMac) return { text: 'stay-awake only works on a Mac.' }
    const [verb = '', ...rest] = e.args.trim().split(/\s+/)
    const amount = rest.join(' ')
    const now = await $.clock.now()

    switch (verb.toLowerCase()) {
      case '':
      case 'status':
        break
      case 'snooze': {
        const ms = amount === '' ? 30 * MIN : parseDuration(amount)
        if (ms === undefined) return { text: `Not a time: "${amount}". Try 30m or 2h.` }
        await $.store.set('snoozeUntil', now + ms)
        await $.store.delete('forceUntil')
        break
      }
      case 'off':
        await $.store.set('snoozeUntil', FOREVER)
        await $.store.delete('forceUntil')
        break
      case 'on':
      case 'resume':
        await $.store.delete('snoozeUntil')
        await $.store.delete('forceUntil')
        break
      case 'for': {
        const ms = parseDuration(amount)
        if (ms === undefined) return { text: `Not a time: "${amount}". Try 30m or 2h.` }
        await $.store.set('forceUntil', now + ms)
        await $.store.delete('snoozeUntil')
        break
      }
      case 'lid': {
        const word = amount.toLowerCase()
        const mode =
          word === 'on' || word === 'always' || word === 'closed'
            ? 'always'
            : word === 'off' || word === 'never' || word === 'open'
              ? 'never'
              : word.startsWith('plug')
                ? 'plugged-in'
                : undefined
        if (mode === undefined) return { text: 'Use: /awake lid on, /awake lid off or /awake lid plugged' }
        await $.store.set('lid', mode)
        lidCheck = undefined
        if (mode !== 'never' && !(await isLidAllowed($, now))) {
          await sync($)

          return {
            text: [
              'Saved, but lid-closed mode still needs its one-time setup.',
              'Paste this line into Terminal (it asks for your Mac password):',
              '',
              SETUP_LINE,
              '',
              'After that it works by itself. A closed Mac that keeps working gets warm: do not put it in a bag.',
            ].join('\n'),
          }
        }
        break
      }
      case 'battery': {
        const word = amount.toLowerCase().replace('%', '')
        if (word === 'on' || word === 'always') await $.store.set('when', 'always')
        else if (word === 'off' || word.startsWith('plug')) await $.store.set('when', 'plugged-in')
        else if (/^\d+$/.test(word) && Number(word) <= 100) await $.store.set('batteryFloor', Number(word))
        else return { text: 'Use: /awake battery on, /awake battery off or /awake battery 30' }
        break
      }
      case 'lid-setup': {
        lidCheck = undefined
        const isReady = await isLidAllowed($, now)

        return {
          text: isReady
            ? 'Lid-closed mode is set up. Turn it on in /config under stay-awake ("Keep going with the lid closed").'
            : [
                'Lid-closed mode needs one setup step, done once, with your Mac password.',
                'It lets this mod switch sleep off and back on, and nothing else.',
                'Paste this line into Terminal:',
                '',
                SETUP_LINE,
                '',
                'Then pick "plugged-in" or "always" in /config under stay-awake.',
                'A closed Mac that keeps working gets warm: do not put it in a bag.',
              ].join('\n'),
        }
      }
      default:
        return { text: HELP }
    }

    await sync($)

    const choices = await describeChoices($)

    return {
      text:
        verb === '' || verb === 'status'
          ? `${summary}\n${choices}\n\n${HELP}`
          : `${summary}\n${choices}`,
    }
  })
}

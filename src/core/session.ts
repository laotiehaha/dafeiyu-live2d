// A turn owns one attempt at speaking. A topic and an outstanding reminder may
// both outlive it. No model, player or storage awaits run in this decision loop.
type Turn = {
  readonly id: number
  readonly origin: string
  readonly controller: AbortController
  readonly voice: boolean
  voiceSubmitted?: boolean
  performancePart: number
}
type ClipOutcome = 'ended'|'paused'|'failed'|'timeout'
type Occurrence = { id: number, dueAt: number }
type Reminder = { id:number, due_at:number }
type Notice<T> = { item:T, text:string }
type ReplyToAction = {kind:'listen'}|{kind:'resume',question:string}
type Response = {action:'listen'}|{action:'speak'}|{action:'clarify'}|{action:'resume',prior:NonNullable<ReturnType<CompanionSession['continuation']>>}
type Message = { role: string, content: string, sources?: unknown, deliveryId?: number }
type Archive = {
  resume(input: string, limit: number): { id: number, draft: string, resume: number } | null
  dismissResume(): void
}
type Entry = { user: Message, reply: Message }

export class CompanionSession<T extends Reminder=Reminder> {
  private active: Turn | null = null
  private serial = 0
  private clip?: {cue:string, renderer:object}
  private listenUntil = 0
  private readonly recent: Entry[] = []
  private readonly notices: Notice<T>[] = []
  private lastWait: 'withdrawn'|'paused'|'timeout'|'failed'|'audio-failed'|'resumed'|undefined
  private readonly alerts = new Map<number, Occurrence & {expiresAt:number}>()
  constructor(private readonly now: () => number = Date.now) {}

  get turn() { return this.active }
  get lastId() { return this.serial }
  get listening() { return this.listenUntil > this.now() }
  get reminderPending() { return this.notices.length>0 }
  diagnostics() {
    return {listening:this.listening,waiting:this.notices.length,active:!!this.active,last:this.lastWait}
  }
  note(reason:NonNullable<typeof this.lastWait>) { this.lastWait=reason }
  enqueue(item:T,text:string) {
    if (this.notices.some(n=>n.item.id===item.id && n.item.due_at===item.due_at)) return
    this.notices.push({item,text})
  }
  withdraw(valid:(item:T)=>boolean, mark:(item:T)=>void) {
    for (let i=this.notices.length-1;i>=0;i--) {
      const {item}=this.notices[i]!
      if (valid(item)) continue
      this.notices.splice(i,1)
      this.note('withdrawn')
      mark(item)
    }
  }
  takeReminder(blocked:boolean,valid:(item:T)=>boolean,mark:(item:T)=>void) {
    if (blocked || this.active || this.listening) return
    this.withdraw(valid,mark)
    return this.notices.shift()
  }

  begin(origin: string, voice: boolean) {
    if (this.active) throw Error('已有对话正在进行')
    const turn: Turn = {id: ++this.serial, origin, voice, controller:new AbortController(), performancePart:0}
    this.active = turn
    return turn
  }

  finish(turn: Turn) {
    if (this.active !== turn) return false
    this.active = null
    this.clip = undefined
    return true
  }

  acceptTranscript(turn:Turn) {
    if (turn!==this.active || !turn.voice || turn.voiceSubmitted || turn.controller.signal.aborted) return false
    turn.voiceSubmitted=true
    return true
  }

  // Main owns the timer and the audio bytes. Only the owner of this exact
  // clip may advance, pause or time out a reply, even after a page reload.
  openClip(turn:Turn,cue:string,renderer:object) {
    if (this.active!==turn || this.clip || turn.controller.signal.aborted) throw Error('无法接管当前播报')
    this.clip={cue,renderer}
  }
  settleClip(id:number,cue:string,renderer:object,outcome:ClipOutcome) {
    const turn=this.active
    if (turn?.id!==id || !this.clip || this.clip.cue!==cue || this.clip.renderer!==renderer) return
    this.clip=undefined
    if (outcome!=='ended') this.note(outcome==='failed' ? 'audio-failed' : outcome)
    return turn
  }

  // Explicit listening is a one-turn courtesy. An abandoned input must not
  // suppress reminders indefinitely. Fresh user activity takes over immediately.
  listen() { this.listenUntil = this.now() + 30_000 }
  userInput() { this.listenUntil = 0 }

  alert(item: Occurrence) {
    this.alerts.set(item.id, {...item, expiresAt:this.now()+15*60_000})
    this.prune()
  }
  private prune() {
    for (const [id,row] of this.alerts) if (row.expiresAt<=this.now()) this.alerts.delete(id)
  }
  reviewAlerts(valid:(item:Occurrence)=>boolean) {
    this.prune()
    for (const [id,row] of this.alerts) if (!valid(row)) this.alerts.delete(id)
  }
  resolveAlert(item: Occurrence) {
    if (this.alerts.get(item.id)?.dueAt === item.dueAt) this.alerts.delete(item.id)
  }
  reminderTarget() {
    this.prune()
    return this.alerts.size === 1 ? this.alerts.values().next().value : undefined
  }

  // Only pairs explicitly admitted at creation may enter fallback history.
  // The display log is deliberately never read as a fallback.
  remember(user:Message, reply:Message, allowed:boolean) {
    if (!allowed || user.role!=='user' || reply.role!=='assistant') return
    this.recent.push({user,reply})
    if (this.recent.length>12) this.recent.shift()
  }
  fallback(limit:number, estimate:(s:string)=>number, budget:number) {
    const out: Message[]=[]
    let used=0
    for (let i=this.recent.length-1; i>=0 && out.length<2*limit; i--) {
      const pair=this.recent[i]!
      if (!pair.reply.content) continue
      used+=estimate(pair.user.content+pair.reply.content)+12
      if (used>budget) break
      out.unshift({role:'user',content:pair.user.content},
        {role:'assistant',content:pair.reply.content,sources:pair.reply.sources})
    }
    return out
  }
  resetConversation() {
    this.recent.length=0
    this.userInput()
  }
  afterAction(applied:boolean,request:ReplyToAction|undefined,archive:Archive|undefined,history:Message[],limit:number):Response {
    if (request?.kind==='listen') {
      if (!applied) this.note('failed')
      return {action:'listen'}
    }
    if (!applied || request?.kind!=='resume') return {action:'speak'}
    const prior=this.continuation(archive,history,'继续说',limit,false)
    const ordinal=request.question.match(/第[一二三四五六七八九十\d]{1,2}./u)?.[0]
    if (prior && (!ordinal || prior.draft.slice(prior.resume).trimStart().startsWith(ordinal))) return {action:'resume',prior}
    return {action:'clarify'}
  }
  // Storage rechecks consent, conversation, expiry and the authoritative
  // delivery position. The visible transcript may have unrelated newer rows.
  continuation(archive:Archive|undefined, history:Message[], text:string, limit:number, interlude:boolean) {
    this.userInput()
    if (!archive) return
    if (!limit) { archive.dismissResume(); return }
    if (interlude) return
    const prior = archive.resume(text,limit)
    if (prior) {
      const entry = history.find(m=>m.role==='assistant' && m.deliveryId===prior.id)
      if (entry) return {...prior,entry}
    }
    archive.dismissResume()
  }
}

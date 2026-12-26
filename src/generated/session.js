// Generated from src/core. Run npm run core:build to update.
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CompanionSession = void 0;
class CompanionSession {
    now;
    active = null;
    serial = 0;
    clip;
    listenUntil = 0;
    recent = [];
    notices = [];
    lastWait;
    alerts = new Map();
    constructor(now = Date.now) {
        this.now = now;
    }
    get turn() { return this.active; }
    get lastId() { return this.serial; }
    get listening() { return this.listenUntil > this.now(); }
    get reminderPending() { return this.notices.length > 0; }
    diagnostics() {
        return { listening: this.listening, waiting: this.notices.length, active: !!this.active, last: this.lastWait };
    }
    note(reason) { this.lastWait = reason; }
    enqueue(item, text) {
        if (this.notices.some(n => n.item.id === item.id && n.item.due_at === item.due_at))
            return;
        this.notices.push({ item, text });
    }
    withdraw(valid, mark) {
        for (let i = this.notices.length - 1; i >= 0; i--) {
            const { item } = this.notices[i];
            if (valid(item))
                continue;
            this.notices.splice(i, 1);
            this.note('withdrawn');
            mark(item);
        }
    }
    takeReminder(blocked, valid, mark) {
        if (blocked || this.active || this.listening)
            return;
        this.withdraw(valid, mark);
        return this.notices.shift();
    }
    begin(origin, voice) {
        if (this.active)
            throw Error('已有对话正在进行');
        const turn = { id: ++this.serial, origin, voice, controller: new AbortController(), performancePart: 0 };
        this.active = turn;
        return turn;
    }
    finish(turn) {
        if (this.active !== turn)
            return false;
        this.active = null;
        this.clip = undefined;
        return true;
    }
    acceptTranscript(turn) {
        if (turn !== this.active || !turn.voice || turn.voiceSubmitted || turn.controller.signal.aborted)
            return false;
        turn.voiceSubmitted = true;
        return true;
    }
    // Main owns the timer and the audio bytes. Only the owner of this exact
    // clip may advance, pause or time out a reply, even after a page reload.
    openClip(turn, cue, renderer) {
        if (this.active !== turn || this.clip || turn.controller.signal.aborted)
            throw Error('无法接管当前播报');
        this.clip = { cue, renderer };
    }
    settleClip(id, cue, renderer, outcome) {
        const turn = this.active;
        if (turn?.id !== id || !this.clip || this.clip.cue !== cue || this.clip.renderer !== renderer)
            return;
        this.clip = undefined;
        if (outcome !== 'ended')
            this.note(outcome === 'failed' ? 'audio-failed' : outcome);
        return turn;
    }
    // Explicit listening is a one-turn courtesy. An abandoned input must not
    // suppress reminders indefinitely. Fresh user activity takes over immediately.
    listen() { this.listenUntil = this.now() + 30_000; }
    userInput() { this.listenUntil = 0; }
    alert(item) {
        this.alerts.set(item.id, { ...item, expiresAt: this.now() + 15 * 60_000 });
        this.prune();
    }
    prune() {
        for (const [id, row] of this.alerts)
            if (row.expiresAt <= this.now())
                this.alerts.delete(id);
    }
    reviewAlerts(valid) {
        this.prune();
        for (const [id, row] of this.alerts)
            if (!valid(row))
                this.alerts.delete(id);
    }
    resolveAlert(item) {
        if (this.alerts.get(item.id)?.dueAt === item.dueAt)
            this.alerts.delete(item.id);
    }
    reminderTarget() {
        this.prune();
        return this.alerts.size === 1 ? this.alerts.values().next().value : undefined;
    }
    // Only pairs explicitly admitted at creation may enter fallback history.
    // The display log is deliberately never read as a fallback.
    remember(user, reply, allowed) {
        if (!allowed || user.role !== 'user' || reply.role !== 'assistant')
            return;
        this.recent.push({ user, reply });
        if (this.recent.length > 12)
            this.recent.shift();
    }
    fallback(limit, estimate, budget) {
        const out = [];
        let used = 0;
        for (let i = this.recent.length - 1; i >= 0 && out.length < 2 * limit; i--) {
            const pair = this.recent[i];
            if (!pair.reply.content)
                continue;
            used += estimate(pair.user.content + pair.reply.content) + 12;
            if (used > budget)
                break;
            out.unshift({ role: 'user', content: pair.user.content }, { role: 'assistant', content: pair.reply.content, sources: pair.reply.sources });
        }
        return out;
    }
    resetConversation() {
        this.recent.length = 0;
        this.userInput();
    }
    afterAction(applied, request, archive, history, limit) {
        if (request?.kind === 'listen') {
            if (!applied)
                this.note('failed');
            return { action: 'listen' };
        }
        if (!applied || request?.kind !== 'resume')
            return { action: 'speak' };
        const prior = this.continuation(archive, history, '继续说', limit, false);
        const ordinal = request.question.match(/第[一二三四五六七八九十\d]{1,2}./u)?.[0];
        if (prior && (!ordinal || prior.draft.slice(prior.resume).trimStart().startsWith(ordinal)))
            return { action: 'resume', prior };
        return { action: 'clarify' };
    }
    // Storage rechecks consent, conversation, expiry and the authoritative
    // delivery position. The visible transcript may have unrelated newer rows.
    continuation(archive, history, text, limit, interlude) {
        this.userInput();
        if (!archive)
            return;
        if (!limit) {
            archive.dismissResume();
            return;
        }
        if (interlude)
            return;
        const prior = archive.resume(text, limit);
        if (prior) {
            const entry = history.find(m => m.role === 'assistant' && m.deliveryId === prior.id);
            if (entry)
                return { ...prior, entry };
        }
        archive.dismissResume();
    }
}
exports.CompanionSession = CompanionSession;

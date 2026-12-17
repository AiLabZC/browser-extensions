export class ChatGPTJobs {
  constructor(now = () => Date.now()) { this.now = now; this.jobs = new Map(); }
  create(query, nonce) {
    for (const [key, job] of this.jobs) if (job.expires < this.now()) this.cancel(key);
    let resolveTarget;
    const target = new Promise(resolve => { resolveTarget = resolve; });
    const timer = setTimeout(() => this.cancel(nonce), 60000);
    timer.unref?.();
    this.jobs.set(nonce, { query, target, resolveTarget, timer, expires: this.now() + 60000, claimed: false });
  }
  bind(nonce, tabId) { this.jobs.get(nonce)?.resolveTarget(tabId); }
  cancel(nonce) { clearTimeout(this.jobs.get(nonce)?.timer); this.bind(nonce, null); this.jobs.delete(nonce); }
  async handle(message, sender) {
    let origin;
    try { origin = new URL(sender.url).origin; } catch { return null; }
    if (origin !== 'https://chatgpt.com' || !sender.tab?.id) return null;
    const job = this.jobs.get(message.nonce);
    if (!job || job.expires < this.now()) { this.cancel(message.nonce); return null; }
    const tabId = await job.target;
    if (this.jobs.get(message.nonce) !== job || tabId !== sender.tab.id || job.expires < this.now()) return null;
    if (message.type === 'chatgpt-request') return job.claimed ? null : { query: job.query };
    if (message.type === 'chatgpt-claim') {
      if (job.claimed) return null;
      job.claimed = true;
      return { allowed: true };
    }
    if (message.type === 'chatgpt-finished') {
      this.cancel(message.nonce);
      return { finished: true, success: !!message.success };
    }
    return null;
  }
}

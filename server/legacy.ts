import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { destination, sourceDeliveryDate, sourceItems, sourceOrderId, sourcePagination, sourceRoute } from './mapping.ts';
import type { Store } from './store.ts';
import type { Extraction, Job } from './types.ts';

/** Archived Toyota n8n and Ollama integration. The local upload engine does not call it. */
export class LegacyToyotaExtraction {
  constructor(
    private store: Store,
    private options: { n8nWebhook: string; serviceSecret: string },
    private finish: (job: Job) => Promise<void>,
  ) {}

  registerCallbacks(app: FastifyInstance) {
    const authorize = async (req: FastifyRequest, reply: FastifyReply) => {
      const secret = Buffer.from(this.options.serviceSecret);
      const supplied = Buffer.from(String(req.headers['x-service-secret'] ?? ''));
      if (!secret.length || supplied.length !== secret.length || !timingSafeEqual(secret, supplied))
        return reply.code(401).send({ error: 'Internal authentication required.' });
    };
    app.post<{ Params: { id: string }; Body: { attempt: string } }>('/internal/jobs/:id/next',
      { onRequest: authorize }, req => this.claim(req.params.id, req.body.attempt));
    app.post<{ Params: { id: string }; Body: { attempt: string; page_id: string; extraction: unknown; error?: string } }>(
      '/internal/jobs/:id/result', { onRequest: authorize }, req =>
        this.result(req.params.id, req.body.attempt, req.body.page_id, req.body.extraction, req.body.error));
  }

  async dispatch(job: Job) {
    try {
      job.state = 'processing';
      job.stage = 'Waiting for n8n';
      this.store.save(job);
      if (!job.pages.some((p) => p.state === 'pending')) {
        await this.finish(job);
        return;
      }
      // At-most-once dispatch: an uncertain webhook response is not blindly retried.
      const response = await fetch(this.options.n8nWebhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Service-Secret': this.options.serviceSecret },
        body: JSON.stringify({ job_id: job.id, attempt: job.attempt }),
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok)
        throw new Error(
          `n8n webhook returned ${response.status}. Check that the Toyota workflow is published and credentials match.`,
        );
    } catch (e) {
      const latest = this.store.get(job.id)!;
      // Do not overwrite a callback that already advanced the job.
      if (
        latest.state === 'processing' &&
        latest.pages.some((p) => p.state !== 'pending' && p.state !== 'error')
      )
        return;
      latest.state = 'interrupted';
      latest.stage = 'Unable to start processing';
      latest.error = e instanceof Error ? e.message : String(e);
      this.store.save(latest);
    }
  }
  async claim(id: string, attempt: string) {
    const job = this.requireActive(id, attempt);
    if (job.pages.some((p) => p.state === 'extracting'))
      throw Object.assign(new Error('A page is already being processed.'), { statusCode: 409 });
    const page = job.pages.find((p) => p.state === 'pending');
    if (!page) {
      await this.finish(job);
      return { done: true, job_id: id, attempt };
    }
    page.state = 'extracting';
    job.stage = `Extracting page ${job.pages.indexOf(page) + 1} of ${job.pages.length}`;
    this.store.save(job);
    return { done: false, job_id: id, attempt, page_id: page.id, document_text: page.text };
  }
  result(id: string, attempt: string, pageId: string, raw: unknown, error?: string) {
    const job = this.requireActive(id, attempt),
      page = job.pages.find((p) => p.id === pageId);
    if (!page) throw Object.assign(new Error('Page not found.'), { statusCode: 404 });
    if (page.state === 'extracted' || page.state === 'error') return { job_id: id, attempt };
    if (page.state !== 'extracting')
      throw Object.assign(new Error('Page has not been claimed.'), { statusCode: 409 });
    try {
      if (error) throw new Error(error);
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('AI returned invalid structured output.');
      const extraction = parsed as Extraction;
      // Prefer unambiguous printed fields. Items must reconcile with the printed
      // TOTAL; full source validation still runs before any order is saved.
      const printedItems = sourceItems(page.text);
      const printedDate = sourceDeliveryDate(page.text);
      const printedId = sourceOrderId(page.text);
      const printedRoute = sourceRoute(page.text);
      const printedPagination = sourcePagination(page.text);
      // A missing or conflicting printed destination must fail even if AI guesses one.
      const printedDestination = destination(page.text);
      page.extraction = {
        ...extraction,
        source_order_id: printedId ?? extraction.source_order_id,
        destination: printedDestination,
        route: printedRoute ?? extraction.route,
        ...(printedPagination ?? {}),
        items: printedItems ?? extraction.items,
        delivery_date: printedDate ?? extraction.delivery_date,
      };
      page.state = 'extracted';
      page.error = undefined;
    } catch (e) {
      page.state = 'error';
      page.error = e instanceof Error ? e.message : 'AI extraction failed.';
    }
    this.store.save(job);
    return { job_id: id, attempt };
  }
  requireActive(id: string, attempt: string) {
    const job = this.store.get(id);
    if (!job) throw Object.assign(new Error('Job not found.'), { statusCode: 404 });
    if (job.attempt !== attempt || job.state !== 'processing')
      throw Object.assign(new Error('Job is no longer active; callback rejected.'), { statusCode: 409 });
    return job;
  }
}

export async function legacyOllamaExtraction(text: string, prompt: string, schema: unknown): Promise<Extraction> {
  const response = await fetch((process.env.OLLAMA_URL ?? 'http://100.109.37.96:11434') + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'glm-4.7-flash:q8_0',
      stream: false,
      think: false,
      format: schema,
      messages: [
        { role: 'system', content: prompt },
        { role: 'user', content: text },
      ],
      options: { temperature: 0, num_ctx: 32768, num_predict: 8192 },
      keep_alive: '30m',
    }),
    signal: AbortSignal.timeout(600000),
  });
  if (!response.ok) throw new Error(`Ollama returned ${response.status}`);
  const data = (await response.json()) as { message: { content: string } };
  return JSON.parse(data.message.content);
}

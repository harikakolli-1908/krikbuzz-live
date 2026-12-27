// Tiny OpenAI-compatible client: Vercel AI Gateway (default), Groq, OpenRouter, Gemini...
export function createLlm(config) {
  let oidc = process.env.VERCEL_OIDC_TOKEN || '';
  let pausedUntil = 0;
  const usingGateway = config.baseUrl.includes('ai-gateway.vercel.sh');
  const key = () => config.apiKey || (usingGateway ? oidc : '');
  return {
    // On Vercel the OIDC token arrives as a request header.
    captureRequest(req) {
      const token = req.headers['x-vercel-oidc-token'];
      if (token) oidc = token;
    },
    available: () => !config.disabled && Boolean(key()) && Date.now() > pausedUntil,
    configured: () => !config.disabled && Boolean(key()),
    async json(system, data, { maxTokens = 800, timeoutMs = 8000 } = {}) {
      if (!this.available()) return null;
      try {
        const res = await fetch(`${config.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { authorization: `Bearer ${key()}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            model: config.model, temperature: 0.4, max_tokens: maxTokens,
            messages: [{ role: 'system', content: system }, { role: 'user', content: JSON.stringify(data) }],
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
        const text = (await res.json()).choices?.[0]?.message?.content ?? '';
        const match = text.match(/\{[\s\S]*\}/);
        return match ? JSON.parse(match[0]) : null;
      } catch (e) {
        console.warn('LLM call failed:', e.message);
        pausedUntil = Date.now() + 15000;
        return null;
      }
    },
  };
}

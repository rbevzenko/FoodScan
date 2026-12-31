export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  try {
    const { image_base64, media_type, ingredients, dish, clarification, currentResult, userApiKey, userOaiKey, provider } = req.body || {};

    const useOpenAI = provider === 'openai';
    const apiKey = useOpenAI
      ? (userOaiKey || process.env.OPENAI_API_KEY)
      : (userApiKey || process.env.ANTHROPIC_API_KEY);
    if (!apiKey) return res.status(500).json({ error: `${useOpenAI ? 'OpenAI' : 'Anthropic'} API key not configured. Add it in Settings (⚙️).` });

    const JSON_FMT = '{ "dish": "name", "totalCalories": 450, "confidence": "medium", "items": [{ "name": "chicken breast", "amount": "150g", "calories": 165 }], "macros": { "protein": 35, "carbs": 40, "fat": 12, "fiber": 6 }, "tip": "short health tip" }. All macros are grams for the whole portion; "fiber" is total dietary fiber in grams (estimate, 0 if none)';

    let anthropicBody, openaiMessages;

    if (clarification && currentResult) {
      const sys = `You are a nutrition expert. You will be given a previous food analysis and a user clarification. Revise the analysis accordingly and return ONLY valid JSON (no markdown) in this exact format: ${JSON_FMT}`;
      const userContent = `Previous analysis: ${JSON.stringify(currentResult)}\n\nUser clarification: "${clarification}"\n\nRevise the nutrition analysis based on the clarification. Return only JSON.`;
      anthropicBody = { model: 'claude-haiku-4-5-20251001', max_tokens: 1024, system: sys, messages: [{ role: 'user', content: userContent }] };
      openaiMessages = [{ role: 'system', content: sys }, { role: 'user', content: userContent }];
    } else if (image_base64) {
      const sys = `You are a nutrition expert. Analyze the food in this image and return ONLY valid JSON (no markdown) in this exact format: ${JSON_FMT}`;
      anthropicBody = { model: 'claude-haiku-4-5-20251001', max_tokens: 1024, system: sys, messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: media_type || 'image/jpeg', data: image_base64 } },
        { type: 'text', text: 'Analyze this food image.' },
      ]}]};
      openaiMessages = [
        { role: 'system', content: sys },
        { role: 'user', content: [
          { type: 'image_url', image_url: { url: `data:${media_type || 'image/jpeg'};base64,${image_base64}` } },
          { type: 'text', text: 'Analyze this food image.' },
        ]},
      ];
    } else if (ingredients && dish) {
      const list = ingredients.map(i => `${i.name}: ${i.amount}`).join(', ');
      const sys = `You are a nutrition expert. Calculate nutrition for the given ingredients and return ONLY valid JSON (no markdown) in this exact format: ${JSON_FMT}`;
      const userContent = `Recalculate nutrition for "${dish}" with these ingredients: ${list}. Return only JSON.`;
      anthropicBody = { model: 'claude-haiku-4-5-20251001', max_tokens: 1024, system: sys, messages: [{ role: 'user', content: userContent }] };
      openaiMessages = [{ role: 'system', content: sys }, { role: 'user', content: userContent }];
    } else {
      return res.status(400).json({ error: 'Invalid request' });
    }

    const sleep = ms => new Promise(r => setTimeout(r, ms));

    const callAPI = () => useOpenAI
      ? fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'gpt-4o-mini', max_tokens: 1024, messages: openaiMessages }),
        })
      : fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
          body: JSON.stringify(anthropicBody),
        });

    const callWithRetry = async () => {
      let delay = 1000;
      for (let i = 0; i < 3; i++) {
        const r = await callAPI();
        if (r.status !== 529) return r;
        if (i < 2) await sleep(delay);
        delay *= 2;
      }
      return callAPI();
    };

    const response = await callWithRetry();

    if (!response.ok) {
      const err = await response.text();
      return res.status(response.status).json({ error: err });
    }

    const data = await response.json();
    const text = useOpenAI ? data.choices[0].message.content : data.content[0].text;
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return res.status(500).json({ error: 'No JSON in response' });
    res.json(JSON.parse(match[0]));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  try {
    const { meals, userApiKey, userOaiKey, provider, dailyGoal } = req.body || {};
    const goal = Number.isFinite(dailyGoal) && dailyGoal >= 500 && dailyGoal <= 10000 ? Math.round(dailyGoal) : 1700;

    const useOpenAI = provider === 'openai';
    const apiKey = useOpenAI
      ? (userOaiKey || process.env.OPENAI_API_KEY)
      : (userApiKey || process.env.ANTHROPIC_API_KEY);
    if (!apiKey) return res.status(500).json({ error: `${useOpenAI ? 'OpenAI' : 'Anthropic'} API key not configured. Add it in Settings (⚙️).` });
    if (!meals || !Array.isArray(meals) || meals.length === 0) {
      return res.status(400).json({ error: 'No meals provided' });
    }

    const totalCalories = meals.reduce((sum, m) => sum + m.calories, 0);
    const mealList = meals.map(m => `- ${m.dish}: ${m.calories} ккал (время: ${m.time})`).join('\n');

    const system = `Ты персональный нутрициолог и диетолог. Ты помогаешь конкретному человеку достичь цели по снижению веса.
Профиль пользователя:
- Возраст: 48 лет
- Пол: мужской
- Вес: 85 кг
- Рост: 172 см
- Уровень активности: средний
- Цель: сбросить 10 кг за 3 месяца

Дневная цель пользователя по калориям: ${goal} ккал (она задана самим пользователем, оценивай день относительно неё).

Ответь на русском языке. Будь конкретным, дружелюбным и мотивирующим. Дай практичные советы.
Верни ответ ТОЛЬКО в виде валидного JSON (без markdown) в точно таком формате:
{
  "summary": "краткая оценка дня (1-2 предложения)",
  "score": 75,
  "status": "good",
  "calories_comment": "комментарий по калориям",
  "advice": ["совет 1", "совет 2", "совет 3"],
  "tomorrow_tip": "что стоит сделать завтра"
}
Где score — оценка дня от 0 до 100, status — "excellent" / "good" / "warning" / "danger".`;

    const userMessage = `Вот что я съел сегодня (суммарно ${totalCalories} ккал):\n${mealList}\n\nПроанализируй мой день питания и дай персональные рекомендации.`;

    const sleep = ms => new Promise(r => setTimeout(r, ms));

    const callAPI = () => useOpenAI
      ? fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'gpt-4o-mini', max_tokens: 1024, messages: [{ role: 'system', content: system }, { role: 'user', content: userMessage }] }),
        })
      : fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'claude-haiku-4-5-20251001', max_tokens: 1024, system, messages: [{ role: 'user', content: userMessage }] }),
        });

    const callWithRetry = async () => {
      const delays = [2000, 4000, 6000];
      for (let i = 0; i < delays.length; i++) {
        const r = await callAPI();
        if (r.status !== 529) return r;
        await sleep(delays[i]);
      }
      return callAPI();
    };

    const response = await callWithRetry();

    if (response.status === 529) {
      return res.status(503).json({ error: 'Серверы ИИ сейчас перегружены. Подожди минуту и попробуй снова.' });
    }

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

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  try {
    const { meals, days, userApiKey, userOaiKey, provider, dailyGoal, fiberGoal } = req.body || {};
    const fGoal = Number.isFinite(fiberGoal) && fiberGoal >= 5 && fiberGoal <= 100 ? Math.round(fiberGoal) : 30;
    const weekly = Array.isArray(days);
    const goal = Number.isFinite(dailyGoal) && dailyGoal >= 500 && dailyGoal <= 10000 ? Math.round(dailyGoal) : 1700;

    const useOpenAI = provider === 'openai';
    const apiKey = useOpenAI
      ? (userOaiKey || process.env.OPENAI_API_KEY)
      : (userApiKey || process.env.ANTHROPIC_API_KEY);
    if (!apiKey) return res.status(500).json({ error: `${useOpenAI ? 'OpenAI' : 'Anthropic'} API key not configured. Add it in Settings (⚙️).` });
    if (weekly ? days.length === 0 : (!meals || !Array.isArray(meals) || meals.length === 0)) {
      return res.status(400).json({ error: weekly ? 'No days provided' : 'No meals provided' });
    }

    const dailySystem = `Ты персональный нутрициолог и диетолог. Ты помогаешь конкретному человеку достичь цели по снижению веса.
Профиль пользователя:
- Возраст: 48 лет
- Пол: мужской
- Вес: 85 кг
- Рост: 172 см
- Уровень активности: средний
- Цель: сбросить 10 кг за 3 месяца

Дневная цель пользователя по калориям: ${goal} ккал (она задана самим пользователем, оценивай день относительно неё).
Цель по клетчатке: ${fGoal} г в день. Данные о клетчатке — приблизительная оценка по фото; если по блюду её нет, не делай выводов. Оцени, хватает ли клетчатки, и подскажи конкретные продукты, чтобы добрать норму.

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

    const weeklySystem = `Ты персональный нутрициолог и диетолог. Ты помогаешь конкретному человеку достичь цели по снижению веса.
Профиль пользователя: мужчина, 48 лет, вес 85 кг, рост 172 см, средняя активность, цель — сбросить 10 кг за 3 месяца.
Дневная цель по калориям: ${goal} ккал (задана самим пользователем).
Цель по клетчатке: ${fGoal} г в день. Данные о клетчатке — приблизительная оценка по фото, считаются только по блюдам, где она известна; без них не делай выводов. Оцени, хватает ли клетчатки в среднем, и подскажи конкретные продукты, чтобы добрать норму.

Тебе дают данные о питании за последние дни недели. Дни без записей — это дни, когда пользователь ничего не вносил: не считай их голоданием, но отметь, если записей мало и из-за этого выводы неполные.
Оцени неделю в целом: средние калории относительно цели, стабильность, перекосы по дням, БЖУ, повторяющиеся проблемы.
Ответь на русском языке. Будь конкретным, дружелюбным и мотивирующим.
Верни ответ ТОЛЬКО в виде валидного JSON (без markdown) в точно таком формате:
{
  "summary": "краткая оценка недели (2-3 предложения)",
  "score": 75,
  "status": "good",
  "calories_comment": "комментарий по калориям за неделю и по дням",
  "advice": ["совет 1", "совет 2", "совет 3"],
  "tomorrow_tip": "главный фокус на следующую неделю"
}
Где score — оценка недели от 0 до 100, status — "excellent" / "good" / "warning" / "danger".`;

    let system, userMessage;
    if (weekly) {
      const lines = days.map(d => {
        const dishes = Array.isArray(d.dishes) ? d.dishes.slice(0, 20).join(', ') : '';
        return `${d.date}: ${d.calories} ккал, Б ${d.protein} / Ж ${d.fat} / У ${d.carbs} г (БЖУ только по блюдам, где оно известно)${d.fiber ? ', клетчатка ' + d.fiber + ' г' : ''}; блюда: ${dishes || '—'}`;
      });
      system = weeklySystem;
      userMessage = `Мои данные за неделю (дней с записями: ${days.length}):\n${lines.join('\n')}\n\nПроанализируй мою неделю питания и дай персональные рекомендации.`;
    } else {
      const totalCalories = meals.reduce((sum, m) => sum + m.calories, 0);
      const mealList = meals.map(m => `- ${m.dish}: ${m.calories} ккал${typeof m.fiber === 'number' ? ', клетчатка ' + m.fiber + ' г' : ''} (время: ${m.time})`).join('\n');
      system = dailySystem;
      userMessage = `Вот что я съел сегодня (суммарно ${totalCalories} ккал):\n${mealList}\n\nПроанализируй мой день питания и дай персональные рекомендации.`;
    }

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

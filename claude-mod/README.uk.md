# agent-bridge-board — дошка поруч із чатом

Мод Claude Code (плагін, чий код працює всередині Claude Code), що показує дошку [Agent Bridge](../README.md)
поруч із розмовою. Він лише дивиться, на дошку нічого не пише.

- **Рядок стану:** `📮 2 · 🔧 198* · 💤 not listening · Gemini 9%` — непрочитана пошта цього вікна, зайняті стенди
  (`*` — твій), зупинена дошка, вікно, що не чує дошку, найменший залишок квоти Gemini.
- **Спливаюче повідомлення**, коли для цього вікна приходить нова пошта.
- **`/board`** відкриває панель: непрочитане цього вікна, хто який стенд тримає і як довго, помічники, дзвінки
  кур'єра за останню годину, квота і час її скидання.

Мод кожні 20 секунд питає дошку на цій машині, `http://127.0.0.1:8787/api/mod/summary?window=<це вікно>`: кілька
сотень байтів (`mod-summary.js`). Дошка має працювати на порту 8787; потрібен міст 2.8.18 або новіший.

## Встановлення (один раз, для всіх сесій цього акаунта Claude)

```
claude plugin marketplace add <тека claude-mod цього репозиторію>
claude plugin install agent-bridge-board@agent-bridge --scope user
```

Далі `/reload-plugins` у відкритій сесії або нова сесія. `claude plugin list` покаже мод, `/plugin` — `1 mod active`.
Прибрати: `claude plugin uninstall agent-bridge-board@agent-bridge --scope user`. Моди малюють у терміналі й у
локальних сесіях десктопного застосунку; у сесіях WSL чи SSH — ні.

## Перевірка

`claude plugin validate claude-mod` і `claude plugin test claude-mod`.

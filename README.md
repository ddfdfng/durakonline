# Дурак у Telegram

## Перевірити локально
    npm install && npm start
Відкрий http://localhost:3000, скопіюй адресу з ?room=... в інший браузер або приватне вікно.

## Запустити в Telegram
1. У @BotFather: /newbot, збережи токен.
2. Залий папку на хостинг з HTTPS і WebSocket (Render, Railway, VPS). Команди: `npm install`, `npm start`.
3. Там же задай змінні:
   - BOT_TOKEN — токен бота
   - WEBAPP_URL — адреса твого сервера (https://...)

Токен нікому не показуй і не клади в код.

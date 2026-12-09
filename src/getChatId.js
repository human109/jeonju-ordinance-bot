import axios from 'axios';
import dotenv from 'dotenv';

// Load environmental variables
dotenv.config();

const token = process.env.TELEGRAM_BOT_TOKEN;

async function getChatId() {
  if (!token || token === '봇_토큰') {
    console.error('❌ Error: TELEGRAM_BOT_TOKEN is not configured in .env file.');
    console.log('Please copy .env.example to .env and fill in your bot token first.');
    process.exit(1);
  }

  console.log('🔍 Fetching updates from Telegram API for Bot...');
  const url = `https://api.telegram.org/bot${token}/getUpdates`;

  try {
    const response = await axios.get(url);
    const updates = response.data.result;

    if (!updates || updates.length === 0) {
      console.log('⚠️ No updates found. Please send a message to your Telegram bot first, then run this command again!');
      console.log('Note: Telegram updates are only retained for a short period of time.');
      return;
    }

    console.log('\n=== 📬 Recent Telegram Chat Message Logs ===');
    const seenChats = new Set();
    
    updates.forEach((update) => {
      const message = update.message || update.channel_post || update.edited_message;
      if (!message || !message.chat) return;

      const chat = message.chat;
      const chatId = chat.id;
      const text = message.text || '[No text content]';
      const date = new Date(message.date * 1000).toLocaleString();

      let senderInfo = '';
      if (chat.type === 'private') {
        senderInfo = `Private Chat: ${chat.first_name || ''} ${chat.last_name || ''} (@${chat.username || 'N/A'})`;
      } else {
        senderInfo = `Group/Channel: "${chat.title || 'N/A'}" (${chat.type})`;
      }

      console.log(`[${date}]`);
      console.log(`- Chat ID: ${chatId}`);
      console.log(`- Type: ${senderInfo}`);
      console.log(`- Last Message: "${text}"`);
      console.log('-------------------------------------------');
      
      seenChats.add(chatId);
    });

    console.log('\n🎯 Suggested chat_id(s) to paste in your .env:');
    seenChats.forEach(id => console.log(`👉 TELEGRAM_CHAT_ID=${id}`));
    console.log('\nSelect the appropriate one and update your .env file!');

  } catch (error) {
    console.error('❌ Failed to fetch updates:', error.response?.data || error.message);
  }
}

getChatId();

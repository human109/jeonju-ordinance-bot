import cron from 'node-cron';
import dotenv from 'dotenv';
import { monitor } from './monitor.js';
import { startTelegramListener } from './telegramListener.js';

// Load environmental variables
dotenv.config();

// Execution entry point (importing this file starts the bot; import
// ./monitor.js instead if you only need monitor()).
const runOnce = process.argv.includes('--once');

if (runOnce) {
  console.log('🏃 Running once...');
  monitor().then(() => {
    console.log('👋 Finished single run execution.');
    process.exit(0);
  }).catch((err) => {
    console.error('❌ Fatal error in single run:', err);
    process.exit(1);
  });
} else {
  const LAW_OC = process.env.LAW_OC;
  const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
  const CRON_SCHEDULE = process.env.CRON_SCHEDULE || '0 * * * *';
  
  console.log(`[Cron] ⏰ Scheduler starting. Cron schedule: "${CRON_SCHEDULE}"`);
  
  // Set up cron job
  const job = cron.schedule(CRON_SCHEDULE, () => {
    console.log('[Cron] Running scheduled monitoring...');
    monitor().catch((err) => {
      console.error('[Cron] ❌ Error running scheduler monitor:', err);
    });
  });

  // Start real-time search listener
  console.log('[Listener] Starting Telegram Message Listener...');
  startTelegramListener(TELEGRAM_BOT_TOKEN, LAW_OC).catch((err) => {
    console.error('[Listener] ❌ Error in Telegram Listener:', err);
  });

  // Handle termination signals gracefully
  const shutdown = () => {
    console.log('\nShutting down bot services gracefully...');
    job.stop();
    process.exit(0);
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

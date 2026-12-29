import fs from 'fs';
import { config } from '../config';
import { executeCmd } from './initialize-database';
import { ResetOptions, selectiveReset } from './selective-reset';

async function parseCommandLineArgs(): Promise<ResetOptions> {
  const args = process.argv.slice(2);
  const options: ResetOptions = {};

  for (const arg of args) {
    switch (arg) {
      case '--skip-teams':
        options.skipTeams = true;
        break;
      case '--skip-users':
        options.skipUsers = true;
        break;
      case '--skip-tokens':
        options.skipTokens = true;
        break;
      case '--skip-device-details':
        options.skipDeviceDetails = true;
        break;
      case '--skip-apps':
        options.skipApps = true;
        break;
      case '--skip-sessions':
        options.skipSessions = true;
        break;
      case '--help':
        console.log(`
Device Farm Selective Reset Options:
  --skip-teams          Skip clearing teams (add --skip-users to keep their members too)
  --skip-users          Skip clearing users and user accounts
  --skip-tokens         Skip clearing API tokens (keeps users too, tokens belong to them)
  --skip-device-details Skip clearing device details (add --skip-teams to keep assignments too)
  --skip-apps           Skip clearing uploaded applications
  --skip-sessions       Skip clearing test sessions and logs
  --help                Show this help message

Examples:
  appium plugin run device-farm reset --skip-teams --skip-users
  appium plugin run device-farm reset --skip-sessions --skip-apps
        `);
        process.exit(0);
    }
  }

  return options;
}

async function main() {
  const options = await parseCommandLineArgs();

  // If no selective options are provided, do a full reset
  const hasSelectiveOptions = Object.values(options).some((value) => value === true);

  if (!hasSelectiveOptions) {
    console.log('No selective options provided, performing full reset...');
    if (fs.existsSync(config.cacheDir)) {
      fs.rmSync(config.cacheDir, { recursive: true, force: true });
    }
    fs.mkdirSync(config.cacheDir, { recursive: true });
    executeCmd('npm run run-db-migration');
  } else {
    console.log('Selective options detected, performing selective reset...');
    console.log('Starting selective reset with options:', options);
    await selectiveReset(options);
  }
}

(async () => await main())();

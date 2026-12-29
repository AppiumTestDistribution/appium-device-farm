import { selectiveReset } from './selective-reset';

async function main() {
  console.log('Starting selective reset to clear only sessions...');
  console.log('Preserving teams, users, tokens, device details, and apps...');
  await selectiveReset({
    skipApps: true,
    skipDeviceDetails: true,
    skipTokens: true,
    skipTeams: true,
    skipUsers: true,
  });
}

(async () => await main())();

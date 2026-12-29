import { selectiveReset } from './selective-reset';

async function main() {
  console.log('Starting selective reset to preserve users and teams...');
  console.log('Preserving teams, users, tokens, and device details...');
  await selectiveReset({
    skipDeviceDetails: true,
    skipTokens: true,
    skipTeams: true,
    skipUsers: true,
  });
}

(async () => await main())();

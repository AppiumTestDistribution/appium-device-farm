import { selectiveReset } from './selective-reset';

async function main() {
  console.log('Starting selective reset to preserve teams, users, and tokens...');
  console.log('Preserving teams, users, and tokens...');
  await selectiveReset({
    skipTokens: true,
    skipTeams: true,
    skipUsers: true,
  });
}

(async () => await main())();

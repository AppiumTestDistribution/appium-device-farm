import { Prisma } from '@prisma/client';
import fs from 'fs';
import path from 'path';
import { config } from '../config';
import { prisma } from '../prisma';

export interface ResetOptions {
  skipTeams?: boolean;
  skipUsers?: boolean;
  skipTokens?: boolean;
  skipDeviceDetails?: boolean;
  skipApps?: boolean;
  skipSessions?: boolean;
}

/**
 * Clears everything that is not skipped: the rows and the files that belong to them.
 * The database file itself is never removed, because it also holds the data to keep.
 */
export async function selectiveReset(options: ResetOptions) {
  // databasePath is a connection string, so the file name ends where the parameters start
  const databaseFile = config.databasePath.split('?')[0];

  // Has to be checked up front, connecting to a missing SQLite file creates an empty one
  if (!fs.existsSync(databaseFile)) {
    reportUnusableDatabase(`There is no database at ${databaseFile}.`);
    return;
  }

  try {
    // All or nothing, so that a failure does not leave the data half cleared
    await prisma.$transaction(getDeleteOperations(options));
  } catch (error) {
    if (!isMissingTableError(error)) {
      throw error;
    }
    reportUnusableDatabase(`The database at ${databaseFile} is empty or outdated.`);
    return;
  } finally {
    await prisma.$disconnect();
  }

  removeFiles(options);
  console.log('Selective reset completed successfully!');
}

/**
 * The order matters: rows go before the rows they refer to. Some foreign keys also cascade, so
 * deleting a row can take rows with it that should be kept.
 */
function getDeleteOperations(options: ResetOptions) {
  const operations: Prisma.PrismaPromise<Prisma.BatchPayload>[] = [];

  if (!options.skipSessions) {
    console.log('Clearing sessions and session logs...');
    operations.push(
      prisma.sessionLog.deleteMany(),
      prisma.testEventJournal.deleteMany(),
      prisma.session.deleteMany(),
      prisma.build.deleteMany(),
    );
  }

  if (!options.skipApps) {
    console.log('Clearing uploaded applications...');
    operations.push(prisma.appInformation.deleteMany());
  }

  if (!options.skipDeviceDetails) {
    console.log('Clearing device details and assignments...');
    operations.push(
      prisma.deviceTags.deleteMany(),
      prisma.teamDevice.deleteMany(),
      prisma.device.deleteMany(),
    );
  }

  if (!options.skipTokens) {
    console.log('Clearing API tokens...');
    operations.push(prisma.apiToken.deleteMany());
  }

  if (!options.skipTeams) {
    console.log('Clearing teams and team members...');
    operations.push(prisma.teamMember.deleteMany(), prisma.team.deleteMany());
  }

  if (!options.skipUsers && options.skipTokens) {
    // Deleting a user deletes their tokens
    console.log('Keeping users, because the API tokens belong to them...');
  } else if (!options.skipUsers) {
    console.log('Clearing users...');
    operations.push(
      // Deleting a user deletes the nodes they added, and deleting a node deletes its devices
      options.skipDeviceDetails
        ? prisma.node.updateMany({ data: { addedBy: null } })
        : prisma.node.deleteMany(),
      prisma.user.deleteMany(),
    );
  }

  return operations;
}

function removeFiles(options: ResetOptions) {
  if (!options.skipSessions) {
    removeEntries(config.sessionAssetsPath);
  }

  if (!options.skipApps) {
    // Uploaded apps are plain files, next to the folder with the session recordings
    removeEntries(config.appsPath, (entry) => entry.isFile());
  }
}

function removeEntries(folder: string, shouldRemove: (entry: fs.Dirent) => boolean = () => true) {
  if (!fs.existsSync(folder)) {
    return;
  }
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    if (shouldRemove(entry)) {
      fs.rmSync(path.join(folder, entry.name), { recursive: true, force: true });
    }
  }
}

function isMissingTableError(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2021';
}

function reportUnusableDatabase(reason: string) {
  console.error(`${reason} Nothing was cleared.`);
  console.error(
    'Set DEVICE_FARM_HOME if the data is in another folder, otherwise run "appium plugin run device-farm setup" first.',
  );
  process.exitCode = 1;
}

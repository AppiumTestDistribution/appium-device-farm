import { prisma } from '../../prisma';
import log from '../../logger';

/**
 * Team service for handling team-related operations
 */
export class TeamService {
  /**
   * Create a new team
   */
  async createTeam(name: string, description?: string) {
    try {
      // Check if team already exists
      const existingTeam = await prisma.team.findUnique({
        where: { name },
      });

      if (existingTeam) {
        throw new Error('Team already exists');
      }

      // Create team
      const team = await prisma.team.create({
        data: {
          name,
          description,
        },
      });

      return team;
    } catch (error) {
      log.error(`Error creating team: ${error}`);
      throw error;
    }
  }

  /**
   * Get all teams
   */
  async getAllTeams() {
    try {
      const teams = await prisma.team.findMany({
        include: {
          teamMembers: {
            include: {
              user: {
                select: {
                  id: true,
                  username: true,
                  role: true,
                },
              },
            },
          },
          teamDevices: true,
        },
      });

      return teams;
    } catch (error) {
      log.error(`Error getting teams: ${error}`);
      throw error;
    }
  }

  /**
   * Get team by ID
   */
  async getTeamById(teamId: string) {
    try {
      const team = await prisma.team.findUnique({
        where: { id: teamId },
        include: {
          teamMembers: {
            include: {
              user: {
                select: {
                  id: true,
                  username: true,
                  role: true,
                },
              },
            },
          },
          teamDevices: true,
        },
      });

      if (!team) {
        throw new Error('Team not found');
      }

      return team;
    } catch (error) {
      log.error(`Error getting team: ${error}`);
      throw error;
    }
  }

  /**
   * Update team
   */
  async updateTeam(teamId: string, name?: string, description?: string) {
    try {
      // Check if team exists
      const team = await prisma.team.findUnique({
        where: { id: teamId },
      });

      if (!team) {
        throw new Error('Team not found');
      }

      // Check if another team has the name
      if (name && (await prisma.team.findFirst({ where: { name, id: { not: teamId } } }))) {
        throw new Error('Team already exists');
      }

      // Update team
      const updatedTeam = await prisma.team.update({
        where: { id: teamId },
        data: {
          name: name || team.name,
          description: description !== undefined ? description : team.description,
        },
      });

      return updatedTeam;
    } catch (error) {
      log.error(`Error updating team: ${error}`);
      throw error;
    }
  }

  /**
   * Delete team
   */
  async deleteTeam(teamId: string) {
    try {
      // Check if team exists
      const team = await prisma.team.findUnique({
        where: { id: teamId },
      });

      if (!team) {
        throw new Error('Team not found');
      }

      await prisma.team.delete({
        where: { id: teamId },
      });

      return { success: true };
    } catch (error) {
      log.error(`Error deleting team: ${error}`);
      throw error;
    }
  }

  /**
   * Add users to team
   */
  async addUserToTeam(userIds: string[], teamId: string) {
    try {
      // Check if users exist
      const users = await prisma.user.findMany({
        where: { id: { in: userIds } },
      });

      if (users.length !== userIds.length) {
        throw new Error('One or more users not found');
      }

      // Check if team exists
      const team = await prisma.team.findUnique({
        where: { id: teamId },
      });

      if (!team) {
        throw new Error('Team not found');
      }

      // Check for existing memberships
      const existingMemberships = await prisma.teamMember.findMany({
        where: {
          userId: { in: userIds },
          teamId,
        },
      });

      if (existingMemberships.length > 0) {
        const existingUserIds = existingMemberships.map((m) => m.userId);
        throw new Error(
          `Users with IDs ${existingUserIds.join(', ')} are already members of this team`,
        );
      }

      // Add users to team
      const teamMembers = await prisma.teamMember.createMany({
        data: userIds.map((userId) => ({
          userId,
          teamId,
        })),
      });

      // Fetch the created team members with their user details
      const createdTeamMembers = await prisma.teamMember.findMany({
        where: {
          userId: { in: userIds },
          teamId,
        },
        include: {
          user: {
            select: {
              id: true,
              username: true,
              role: true,
            },
          },
          team: true,
        },
      });

      return createdTeamMembers;
    } catch (error) {
      log.error(`Error adding users to team: ${error}`);
      throw error;
    }
  }

  /**
   * Remove user from team
   */
  async removeUserFromTeam(userIds: string[], teamId: string) {
    try {
      // Remove users from team
      await prisma.teamMember.deleteMany({
        where: {
          teamId: teamId,
          userId: {
            in: userIds,
          },
        },
      });

      return { success: true };
    } catch (error) {
      log.error(`Error removing users from team: ${error}`);
      throw error;
    }
  }

  /**
   * Add devices to team
   */
  async addDeviceToTeam(deviceIds: string[], teamId: string) {
    try {
      // Check if users exist
      const devices = await prisma.device.findMany({
        where: { id: { in: deviceIds } },
      });

      if (devices.length !== deviceIds.length) {
        throw new Error('One or more devices not found');
      }

      // Check if team exists
      const team = await prisma.team.findUnique({
        where: { id: teamId },
      });

      if (!team) {
        throw new Error('Team not found');
      }

      // Check for existing devices
      const existingDevices = await prisma.teamDevice.findMany({
        where: {
          deviceId: { in: deviceIds },
          teamId,
        },
      });

      if (existingDevices.length > 0) {
        const existingDeviceIds = existingDevices.map((m) => m.deviceId);
        throw new Error(
          `Devices with IDs ${existingDeviceIds.join(', ')} are already members of this team`,
        );
      }

      // Add users to team
      const teamDevices = await prisma.teamDevice.createMany({
        data: deviceIds.map((deviceId) => ({
          deviceId,
          teamId,
        })),
      });

      // Fetch the created team members with their user details
      const createdTeamDevices = await prisma.teamDevice.findMany({
        where: {
          deviceId: { in: deviceIds },
          teamId,
        },
        include: {
          device: true,
          team: true,
        },
      });

      return createdTeamDevices.map((td) => ({
        ...td,
        device: td.device ? { ...td.device, usage: Number(td.device.usage) } : null,
      }));
    } catch (error) {
      log.error(`Error adding devices to team: ${error}`);
      throw error;
    }
  }

  /**
   * Remove Device from team
   */
  async removeDeviceFromTeam(deviceIds: string[], teamId: string) {
    try {
      // Remove users from team
      await prisma.teamDevice.deleteMany({
        where: {
          teamId: teamId,
          deviceId: {
            in: deviceIds,
          },
        },
      });

      return { success: true };
    } catch (error) {
      log.error(`Error removing devices from team: ${error}`);
      throw error;
    }
  }

  /**
   * Get teams for user
   */
  async getTeamsForUser(userId: string) {
    try {
      const teamMembers = await prisma.teamMember.findMany({
        where: {
          userId,
        },
        include: {
          team: {
            include: {
              teamDevices: true,
            },
          },
        },
      });

      return teamMembers.map((member) => member.team);
    } catch (error) {
      log.error(`Error getting teams for user: ${error}`);
      throw error;
    }
  }
}

export const teamService = new TeamService();

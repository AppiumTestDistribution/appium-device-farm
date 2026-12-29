import axios from 'axios';
import DeviceFarmApiService from '../api-service';
import apiClient from '../api-service/api-client';
import { throwIfRefused } from '../api-service/throw-if-refused';
import { User } from './AuthService';

export interface TeamMember {
  id: string;
  userId: string;
  teamId: string;
  createdAt: string;
  updatedAt: string;
  user: {
    id: string;
    username: string;
    role: string;
  };
}

export interface TeamDevice {
  id: string;
  deviceId: string;
  teamId: string;
  createdAt: string;
  updatedAt: string;
}

export interface Team {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  teamMembers: TeamMember[];
  teamDevices: TeamDevice[];
}

class TeamsService {
  public async getAll(): Promise<Team[]> {
    return throwIfRefused(await apiClient.makeGETRequest('/teams', {}));
  }

  public async create(team: Pick<Team, 'name' | 'description'>): Promise<Team> {
    return throwIfRefused(await apiClient.makePOSTRequest('/teams', {}, team));
  }

  public async updateTeam(teamId: string, team: Partial<Team>): Promise<Team> {
    return throwIfRefused(await apiClient.makePUTRequest(`/teams/${teamId}`, {}, team));
  }

  public async manageMembers(teamId: string, add: string[], remove: string[]): Promise<Team> {
    return throwIfRefused(
      await apiClient.makePOSTRequest(`/teams/${teamId}/members`, {}, { add, remove }),
    );
  }

  public async manageDevices(teamId: string, add: string[], remove: string[]): Promise<Team> {
    return throwIfRefused(
      await apiClient.makePOSTRequest(`/teams/${teamId}/devices`, {}, { add, remove }),
    );
  }

  public async deleteTeam(teamId: string): Promise<void> {
    await throwIfRefused(await apiClient.makeDELETERequest(`/teams/${teamId}`));
  }
}

export default new TeamsService();

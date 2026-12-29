import { createRoot, Root } from 'react-dom/client';
import { HashRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import apiClient from '../api-service/api-client';
import ProtectedRoute from '../components/auth/ProtectedRoute';
import Login from '../pages/Auth/Login';
import Teams from '../pages/Teams';
import AuthService from '../services/AuthService';
import { AuthProvider, useAuth } from './AuthContext';

/**
 * The server stops accepting a login when it restarts or when the login gets too old. A dashboard
 * that is open at that moment has to ask for a new login instead of showing empty pages.
 */

const ADMIN = { id: 'admin-id', username: 'admin', role: 'admin', accessKey: 'key' };

/** The login that the server accepts, null if it runs without authentication */
let validLogin: string | null;
let container: HTMLElement;
let root: Root;

function answer(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status });
}

/** Answers like the real server, which needs a moment too */
async function server(url: URL, init?: RequestInit) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  const path = url.pathname.replace('/device-farm/api', '');
  if (path === '/auth/login') {
    if (JSON.parse(init?.body as string).password !== 'right') {
      return answer(401, { message: 'Invalid credentials' });
    }
    validLogin = 'new-login';
    return answer(200, { token: validLogin, user: ADMIN });
  }
  const authorization = new Headers(init?.headers).get('Authorization');
  if (validLogin !== null && authorization !== `Bearer ${validLogin}`) {
    return answer(401, { message: 'Invalid or expired token' });
  }
  if (path === '/auth/me') {
    return answer(200, ADMIN);
  }
  if (path === `/users/${ADMIN.id}`) {
    return answer(401, { message: 'You do not have permission to update the role' });
  }
  return answer(200, []);
}

const DevicePage = () => <p>Devices, {useAuth().isAuthDisabled ? 'no login' : 'logged in'}</p>;

async function open(page: string, text: string) {
  window.history.replaceState(null, '', page);
  root.render(
    <HashRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route
            path="/device-farm"
            element={
              <ProtectedRoute>
                <DevicePage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/teams"
            element={
              <ProtectedRoute adminOnly>
                <Teams />
              </ProtectedRoute>
            }
          />
        </Routes>
      </AuthProvider>
    </HashRouter>,
  );
  await see(text);
}

function see(text: string) {
  return vi.waitFor(() => expect(container.textContent).toContain(text), { timeout: 3000 });
}

function type(id: string, value: string) {
  const input = container.querySelector(`#${id}`)!;
  // React does not notice a plain assignment
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function logIn(password: string) {
  await vi.waitFor(() => expect(container.querySelector('form')).not.toBeNull(), { timeout: 3000 });
  expect(window.location.hash).toBe('#/login');
  type('username', ADMIN.username);
  type('password', password);
  container.querySelector('form')!.requestSubmit();
}

beforeEach(() => {
  validLogin = 'old-login';
  localStorage.setItem('token', validLogin);
  vi.stubGlobal('fetch', vi.fn(server));
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(() => {
  root.unmount();
  container.remove();
  localStorage.clear();
  apiClient.setToken(null);
  vi.unstubAllGlobals();
});

describe('a login that ends while the dashboard is open', () => {
  it('is asked for again, and the user gets back to the same page', async () => {
    await open('#/device-farm', 'Devices, logged in');
    validLogin = 'none yet';

    window.location.hash = '#/teams?tab=1';
    await logIn('right');

    await see('No teams found.');
    expect(window.location.hash).toBe('#/teams?tab=1');
    expect(localStorage.getItem('token')).toBe('new-login');
  });

  it('is removed from the browser', async () => {
    await open('#/device-farm', 'Devices, logged in');
    validLogin = 'none yet';

    await apiClient.makeGETRequest('/device', {});

    expect(localStorage.getItem('token')).toBeNull();
  });

  it('is noticed on streamed requests too', async () => {
    await open('#/device-farm', 'Devices, logged in');
    validLogin = 'none yet';

    await apiClient.makeStreamRequest('/dashboard/server/node-id/appium_logs');

    await logIn('right');
    await see('Devices, logged in');
  });

  it('is asked for when the server starts to require one', async () => {
    localStorage.clear();
    validLogin = null;
    await open('#/device-farm', 'Devices, no login');
    validLogin = 'none yet';

    await apiClient.makeGETRequest('/device', {});

    await logIn('right');
    await see('Devices, logged in');
  });
});

describe('a login that is still valid', () => {
  it('survives a 401 that is about a permission', async () => {
    await open('#/teams', 'No teams found.');

    await expect(AuthService.updateUser(ADMIN.id, { role: 'admin' })).rejects.toThrow(/401/);

    expect(localStorage.getItem('token')).toBe('old-login');
    expect(window.location.hash).toBe('#/teams');
  });

  it('is taken over from another tab', async () => {
    await open('#/device-farm', 'Devices, logged in');
    validLogin = 'login-of-the-other-tab';
    localStorage.setItem('token', validLogin);
    const reload = vi.fn();
    vi.stubGlobal('location', { origin: window.location.origin, reload });

    await apiClient.makeGETRequest('/device', {});

    expect(reload).toHaveBeenCalledOnce();
    expect(localStorage.getItem('token')).toBe('login-of-the-other-tab');
  });
});

describe('the login page', () => {
  it('shows an error for a wrong password', async () => {
    localStorage.clear();
    await open('#/teams', 'Username');

    await logIn('wrong');
    await see('Invalid username or password');

    await logIn('right');
    await see('No teams found.');
  });

  it('does not appear on a server without authentication', async () => {
    localStorage.clear();
    validLogin = null;
    await open('#/teams', 'No teams found.');

    await expect(AuthService.updateUser(ADMIN.id, { role: 'admin' })).rejects.toThrow(/401/);

    // Leave the dashboard time to change the page
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(window.location.hash).toBe('#/teams');
  });
});

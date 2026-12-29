import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import UsersPage from './Users';

/**
 * Admins change the name and the role of users here. They must not have to give a user a new
 * password for that.
 */

const USER = {
  id: 'user-id',
  username: 'ada',
  firstname: 'Ada',
  lastname: 'Byron',
  role: 'user',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  isActive: true,
};

/** What the page has sent to the server to be saved */
let saved: unknown[];
let container: HTMLElement;
let root: Root;

async function server(_url: URL, init?: RequestInit) {
  if (init?.method) {
    saved.push(JSON.parse(init.body as string));
  }
  return new Response(JSON.stringify([USER]));
}

/** Waits for the element. The last one counts, because an open form comes after the page. */
function find(selector: string, text = '') {
  return vi.waitFor(() => {
    const element = [...container.querySelectorAll<HTMLElement>(selector)]
      .filter(({ textContent }) => textContent?.includes(text))
      .at(-1);
    if (!element) throw new Error(`The page does not show ${selector} "${text}"`);
    return element;
  });
}

async function click(button: string) {
  (await find('button', button)).click();
}

async function type(name: string, value: string) {
  const input = await find(`input[name="${name}"]`);
  // React does not notice a plain assignment
  Reflect.set(HTMLInputElement.prototype, 'value', value, input);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

/** The form closes when the server has saved the user */
async function saveChanges() {
  await click('Save Changes');
  await vi.waitFor(() => expect(container.querySelector('input')).toBeNull());
}

beforeEach(() => {
  saved = [];
  vi.stubGlobal('fetch', vi.fn(server));
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  root.render(<UsersPage />);
});

afterEach(() => {
  root.unmount();
  container.remove();
  vi.unstubAllGlobals();
});

describe('editing a user', () => {
  beforeEach(async () => {
    (await find('button[title="Actions"]')).click();
    await click('Edit User');
  });

  it('keeps the password if no new one is entered', async () => {
    await type('lastname', 'Lovelace');
    await saveChanges();

    expect(saved).toEqual([{ firstname: 'Ada', lastname: 'Lovelace', role: 'user' }]);
  });

  it('saves a new password', async () => {
    await type('password', 'a new one');
    await saveChanges();

    expect(saved).toEqual([
      { firstname: 'Ada', lastname: 'Byron', role: 'user', password: 'a new one' },
    ]);
  });

  it('does not accept a password of only spaces', async () => {
    await type('password', '   ');
    await click('Save Changes');

    await find('p', 'Password cannot be only spaces');
    expect(saved).toEqual([]);
  });

  it('keeps the browser from filling in a password', async () => {
    const password = await find('input[name="password"]');

    expect(password.getAttribute('autocomplete')).toBe('new-password');
  });
});

describe('creating a user', () => {
  it('still needs a password', async () => {
    await click('Create User');
    await type('firstname', 'Grace');
    await type('lastname', 'Hopper');
    await type('username', 'grace');
    await click('Create User');

    await find('p', 'Password is required');
    expect(saved).toEqual([]);
  });
});

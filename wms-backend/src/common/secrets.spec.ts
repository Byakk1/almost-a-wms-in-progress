type SecretsModule = typeof import('./secrets');

function loadFreshSecrets(): SecretsModule {
  let mod!: SecretsModule;
  jest.isolateModules(() => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require('./secrets') as SecretsModule;
  });
  return mod;
}

describe('secrets fail-fast invariants', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.JWT_SECRET;
    delete process.env.JWT_REFRESH_SECRET;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('throws when JWT_SECRET is missing or shorter than 32 chars', () => {
    const mod1 = loadFreshSecrets();
    expect(() => mod1.jwtSecret()).toThrow(/JWT_SECRET is missing or shorter than 32/);

    process.env.JWT_SECRET = 'short-secret';
    const mod2 = loadFreshSecrets();
    expect(() => mod2.jwtSecret()).toThrow(/JWT_SECRET is missing or shorter than 32/);
  });

  it('rejects identical JWT_SECRET and JWT_REFRESH_SECRET', () => {
    const same = 'a'.repeat(32);
    process.env.JWT_SECRET = same;
    process.env.JWT_REFRESH_SECRET = same;
    const mod = loadFreshSecrets();
    expect(() => mod.jwtRefreshSecret()).toThrow(/must differ from JWT_SECRET/);
  });

  it('accepts distinct 32+ char secrets from environment', () => {
    process.env.JWT_SECRET = 'a'.repeat(32);
    process.env.JWT_REFRESH_SECRET = 'b'.repeat(32);
    const mod = loadFreshSecrets();
    expect(mod.jwtSecret()).toBe('a'.repeat(32));
    expect(mod.jwtRefreshSecret()).toBe('b'.repeat(32));
  });
});

import { expect } from 'chai';
import path from 'path';
import ChromeDriverManager from '../../src/device-managers/ChromeDriverManager';
import { fs, tempDir } from 'appium/support';
import { getModuleRoot, getChromedriverBinaryPath } from '../../src/chromeUtils';

describe('Chrome Driver Manager', function () {
  this.timeout(500000);
  it.skip('Should fetch chrome driver for given version', async () => {
    const chromeDriverManager = await ChromeDriverManager.getInstance();
    await chromeDriverManager.downloadChromeDriver(83);
    await chromeDriverManager.downloadChromeDriver(84);
    (await fs.readdir(await getChromedriverBinaryPath(getModuleRoot()))).length.should.be.eql(3);
  });
});

describe('Chrome Driver binary lookup', () => {
  let dir;

  beforeEach(async () => {
    dir = await tempDir.openDir();
  });

  afterEach(async () => {
    await fs.rimraf(dir);
  });

  it('should find the binary and ignore folders with a similar name', async () => {
    await fs.mkdir(path.join(dir, 'chromedriver-archive'));
    await fs.writeFile(path.join(dir, 'chromedriver_mac'), '');
    expect(await getChromedriverBinaryPath(dir, 'mac')).to.equal(
      path.join(dir, 'chromedriver_mac'),
    );
  });

  it('should fall back to the default name when there is no binary', async () => {
    expect(await getChromedriverBinaryPath(dir, 'mac')).to.equal(path.join(dir, 'chromedriver'));
  });
});

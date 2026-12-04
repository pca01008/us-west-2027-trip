import { mkdir, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';

export function createRequestAttempts(tripId, localDirectory = process.env.LOCALAPPDATA) {
  if (!localDirectory) throw new Error('Windows 로컬 요청 기록 폴더를 찾을 수 없습니다.');
  const directory = join(localDirectory, 'WestboundTrip', tripId, 'requests');
  const pathFor = id => join(directory, id + '.json');
  return {
    async claim(id, revision) {
      try {
        await mkdir(directory, { recursive: true });
        const handle = await open(pathFor(id), 'wx');
        try {
          await handle.writeFile(JSON.stringify({ revision, startedAt: new Date().toISOString() }) + '\n');
          await handle.sync();
        } finally {
          await handle.close();
        }
        return true;
      } catch (error) {
        if (error.code === 'EEXIST') return false;
        throw new Error('Windows 로컬 요청 기록을 저장할 수 없습니다. 폴더 접근 권한을 확인해 주세요.');
      }
    },
    async release(id) {
      try { await unlink(pathFor(id)); }
      catch (error) {
        if (error.code !== 'ENOENT') throw new Error('Windows 로컬 요청 기록을 정리할 수 없습니다. 같은 요청 ID로 상태를 확인해 주세요.');
      }
    }
  };
}

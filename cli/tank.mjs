import { readFile } from 'node:fs/promises';
import { createTank, listTanks, publishStrategy, publicTank, readTank, renameTank, setAvatar } from './tanks.mjs';

const [command = 'list', id, value, ...rest] = process.argv.slice(2);
try {
  if (command === 'help' || command === '--help') {
    console.log('tank list | show ID | create ID NAME [easy|medium|hard] | name ID NAME | strategy ID FILE.mjs | avatar ID IMAGE');
  } else {
    if (rest.length > (command === 'create' ? 1 : 0) || (command !== 'list' && !id) ||
      (['create', 'name', 'strategy', 'avatar'].includes(command) && !value)) {
      throw new Error('参数不完整，请运行 npm run tank -- help');
    }
    const commands = {
      list: listTanks,
      show: async () => publicTank(await readTank(id)),
      create: () => createTank(id, value, rest[0]),
      name: () => renameTank(id, value),
      strategy: () => publishStrategy(id, value),
      avatar: async () => setAvatar(id, await readFile(value)),
    };
    if (!Object.hasOwn(commands, command)) throw new Error('未知命令 ' + command);
    console.log(JSON.stringify(await commands[command](), null, 2));
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }

// Starts Bard (see server.ts).
import { listen, server } from './server.ts';

listen();
const stop = () => server.close(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

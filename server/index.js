import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import express from 'express';
import { Server } from 'socket.io';

import { CONFIG } from '../shared/config.js';
import { createAuthRouter, createSessionMiddleware, loadSessionSecret } from './auth.js';
import { RoomManager } from './room.js';
import { JsonSessionStore } from './session-store.js';
import { createUserStore } from './users.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const callAck = (ack, payload) => {
  if (typeof ack === 'function') ack(payload);
};

export function createGameServer({ config = {}, dataDir = path.join(ROOT, 'data') } = {}) {
  const mergedConfig = { ...CONFIG, ...config };
  const app = express();
  app.disable('x-powered-by');

  const store = createUserStore({ file: path.join(dataDir, 'users.json') });
  const sessionStore = new JsonSessionStore({ file: path.join(dataDir, 'sessions.json') });
  const sessionMiddleware = createSessionMiddleware({
    secret: loadSessionSecret(path.join(dataDir, 'session-secret.txt')),
    store: sessionStore,
  });

  app.use(
    (req, res, next) => {
      res.setHeader('Cache-Control', 'no-store');
      next();
    },
    express.json({ limit: '16kb' }),
    sessionMiddleware,
  );
  app.use('/shared', express.static(path.join(ROOT, 'shared')));
  app.use(express.static(path.join(ROOT, 'public'), { extensions: ['html'] }));
  app.use(createAuthRouter({ store }));

  app.get('/health', (req, res) => {
    res.json({
      ok: true,
      rooms: manager.getRoomCount(),
      accounts: store.count(),
      uptimeSeconds: Math.round(process.uptime()),
    });
  });

  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    serveClient: true,
    pingInterval: 10_000,
    pingTimeout: 8_000,
  });
  // Share the express-session instance with the Socket.IO handshake so a socket
  // knows which account opened it.
  io.engine.use(sessionMiddleware);
  const manager = new RoomManager(io, mergedConfig, {
    recordMatch: (username, entry) => store.recordMatch(username, entry),
  });

  io.on('connection', (socket) => {
    socket.data.account = socket.request?.session?.user ?? null;
    socket.on('room:create', (payload, ack) => {
      try {
        callAck(ack, manager.createRoom(socket, payload?.name, payload?.guest === true));
      } catch (error) {
        console.error('room:create failed', error);
        callAck(ack, { ok: false, error: 'server', message: 'Could not create the room.' });
      }
    });

    socket.on('room:join', (payload, ack) => {
      try {
        callAck(ack, manager.joinRoom(socket, payload?.code, payload?.name, payload?.guest === true));
      } catch (error) {
        console.error('room:join failed', error);
        callAck(ack, { ok: false, error: 'server', message: 'Could not join the room.' });
      }
    });

    socket.on('room:resume', (payload, ack) => {
      try {
        const result = manager.resumeRoom(
          socket,
          payload?.code,
          payload?.token,
          payload?.guest === true,
        );
        callAck(ack, result);
      } catch (error) {
        console.error('room:resume failed', error);
        callAck(ack, { ok: false, error: 'server', message: 'Could not resume the match.' });
      }
    });

    socket.on('room:leave', (payload, ack) => {
      try {
        callAck(ack, manager.leaveRoom(socket));
      } catch (error) {
        console.error('room:leave failed', error);
        callAck(ack, { ok: false, error: 'server' });
      }
    });

    socket.on('input:move', (payload) => {
      const direction = payload?.dir;
      if (direction !== null && typeof direction !== 'string') return;
      manager.input(socket, direction);
    });

    socket.on('skill:cast', (payload) => {
      try {
        const result = manager.castSkill(socket, payload?.skill, payload);
        if (!result.ok) {
          socket.emit('game:error', {
            error: result.error,
            message: result.message || 'That skill cannot be used right now.',
            skill: payload?.skill,
          });
        }
      } catch (error) {
        console.error('skill:cast failed', error);
        socket.emit('game:error', { error: 'server', message: 'The skill failed.' });
      }
    });

    socket.on('game:rematch', (payload, ack) => {
      try {
        callAck(ack, manager.rematch(socket));
      } catch (error) {
        console.error('game:rematch failed', error);
        callAck(ack, { ok: false, error: 'server', message: 'Could not rematch.' });
      }
    });

    socket.on('game:cheat', (payload, ack) => {
      try {
        callAck(ack, manager.setCheat(socket, payload?.enabled));
      } catch (error) {
        console.error('game:cheat failed', error);
        callAck(ack, { ok: false, error: 'server', message: 'Could not toggle cheat mode.' });
      }
    });

    socket.on('game:thaw', (payload, ack) => {
      try {
        callAck(ack, manager.tapThaw(socket));
      } catch (error) {
        console.error('game:thaw failed', error);
        callAck(ack, { ok: false, error: 'server' });
      }
    });

    socket.on('game:examAnswer', (payload, ack) => {
      try {
        callAck(ack, manager.submitExam(socket, payload?.answers));
      } catch (error) {
        console.error('game:examAnswer failed', error);
        callAck(ack, { ok: false, error: 'server', message: 'Could not submit the exam.' });
      }
    });

    socket.on('dev:effect', (payload, ack) => {
      try {
        callAck(ack, manager.applyDevEffect(socket, payload?.effect, payload?.target));
      } catch (error) {
        console.error('dev:effect failed', error);
        callAck(ack, { ok: false, error: 'server', message: 'Could not apply that effect.' });
      }
    });

    socket.on('disconnect', () => {
      manager.handleDisconnect(socket);
    });
  });

  const listen = (port = Number(process.env.PORT) || mergedConfig.port) =>
    new Promise((resolve, reject) => {
      const onError = (error) => {
        httpServer.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        httpServer.off('error', onError);
        resolve(httpServer.address().port);
      };
      httpServer.once('error', onError);
      httpServer.once('listening', onListening);
      httpServer.listen(port, '0.0.0.0');
    });

  const close = () =>
    new Promise((resolve) => {
      manager.closeAll();
      io.close(() => {
        sessionStore.close();
        resolve();
      });
    });

  return {
    app,
    httpServer,
    io,
    manager,
    store,
    config: mergedConfig,
    listen,
    close,
  };
}

function localAddresses() {
  const addresses = [];
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) addresses.push(entry.address);
    }
  }
  return addresses;
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const gameServer = createGameServer();
  const port = await gameServer.listen();
  console.log(`Dash2Frontier is running at http://localhost:${port}`);
  for (const address of localAddresses()) {
    console.log(`  On your local network: http://${address}:${port}`);
  }

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\nClosing the mine...');
    await gameServer.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

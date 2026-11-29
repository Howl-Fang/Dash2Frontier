// Socket event wiring shared by the Durable Object host and the test harness.
// The payload/ack shape mirrors the original Socket.IO handlers one-for-one.

const callAck = (ack, payload) => {
  if (typeof ack === 'function') ack(payload);
};

export function attachGameHandlers(manager, socket) {
  socket.on('room:create', (payload, ack) => {
    try {
      callAck(ack, manager.createRoom(socket, payload?.name));
    } catch (error) {
      console.error('room:create failed', error);
      callAck(ack, { ok: false, error: 'server', message: 'Could not create the room.' });
    }
  });

  socket.on('room:join', (payload, ack) => {
    try {
      callAck(ack, manager.joinRoom(socket, payload?.code, payload?.name));
    } catch (error) {
      console.error('room:join failed', error);
      callAck(ack, { ok: false, error: 'server', message: 'Could not join the room.' });
    }
  });

  socket.on('room:resume', (payload, ack) => {
    try {
      callAck(ack, manager.resumeRoom(socket, payload?.code, payload?.token));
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
}

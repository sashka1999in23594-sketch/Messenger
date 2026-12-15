import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { liveChatSchema } from '@omni/shared';
import { parse } from '../../lib/errors.js';
import { requireAuth } from '../../http/request.js';

type P = { Params: { id: string } };
const remindBody = z.object({ on: z.boolean() });

/** Прямые эфиры и премьеры: состояние — REST, видео эфира — WebRTC, сигналы — WebSocket. */
export async function liveRoutes(app: FastifyInstance): Promise<void> {
  const { live, posts } = app.ctx.services;
  const chatLimit = { rateLimit: { max: 30, timeWindow: '1 minute' } };

  app.get('/premieres', async (req) => ({ items: posts.premieres(requireAuth(req).userId) }));
  app.post<P>('/premieres/:id/remind', async (req) => {
    posts.remindPremiere(requireAuth(req).userId, req.params.id, parse(remindBody, req.body).on);
    return { ok: true };
  });
  /** Комната премьеры: кто смотрит вместе и чат */
  app.post<P>('/premieres/:id/join', async (req) => {
    const auth = requireAuth(req);
    posts.viewable(auth.userId, req.params.id);
    live.joinRoom(`premiere:${req.params.id}`, auth.userId, auth.sessionId);
    return { watching: live.roomSize(`premiere:${req.params.id}`), chat: live.history(`premiere:${req.params.id}`) };
  });
  app.post<P>('/premieres/:id/leave', async (req) => {
    const auth = requireAuth(req);
    live.leaveRoom(`premiere:${req.params.id}`, auth.userId, auth.sessionId);
    return { ok: true };
  });
  app.post<P>('/premieres/:id/chat', { config: chatLimit }, async (req, reply) => {
    const auth = requireAuth(req);
    posts.viewable(auth.userId, req.params.id);
    live.joinRoom(`premiere:${req.params.id}`, auth.userId, auth.sessionId);
    return reply.status(201).send(live.say(`premiere:${req.params.id}`, auth.userId, parse(liveChatSchema, req.body).text));
  });
}

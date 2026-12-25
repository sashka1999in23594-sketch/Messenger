import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { deviceKeySchema, e2eeDeviceId, registerE2eeSchema, shareHistorySchema } from '@omni/shared';
import { parse } from '../../lib/errors.js';
import { requestMeta, requireAuth } from '../../http/request.js';

export async function keysRoutes(app: FastifyInstance): Promise<void> {
  const { services } = app.ctx;

  // ─── Сквозное шифрование (протокол Signal) ───
  const known = z.object({ known: z.array(e2eeDeviceId).max(5000).default([]) });
  app.put('/e2ee/device', async (req) => services.e2ee.register(requireAuth(req).userId, parse(registerE2eeSchema, req.body), requestMeta(req)));
  app.get('/e2ee/devices', async (req) => ({ items: services.e2ee.ownDevices(requireAuth(req).userId) }));
  app.delete<{ Params: { deviceId: string } }>('/e2ee/devices/:deviceId', async (req) => {
    services.e2ee.revoke(requireAuth(req).userId, req.params.deviceId);
    return { ok: true };
  });
  app.post<{ Params: { deviceId: string } }>('/e2ee/devices/:deviceId/bundle', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) =>
    services.e2ee.ownBundle(requireAuth(req).userId, req.params.deviceId),
  );
  // Каждый запрос расходует одноразовые ключи собеседников — лимит не даёт их вычерпать
  app.post<{ Params: { id: string } }>('/e2ee/chats/:id/bundles', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const { userId } = requireAuth(req);
    services.chats.assertCanPost(userId, req.params.id);
    return services.e2ee.bundles(req.params.id, parse(known, req.body).known);
  });
  app.get<{ Params: { id: string } }>('/e2ee/chats/:id/devices', async (req) => {
    const { userId } = requireAuth(req);
    services.chats.get(userId, req.params.id);
    return { items: services.e2ee.chatDevices(req.params.id) };
  });
  app.post('/e2ee/history', { bodyLimit: 1024 * 1024, config: { rateLimit: { max: 300, timeWindow: '10 minutes' } } }, async (req) => {
    const input = parse(shareHistorySchema, req.body);
    return { shared: services.e2ee.shareHistory(requireAuth(req).userId, input.fromDeviceId, input.deviceId, input.items) };
  });

  app.put('/keys/devices', async (req) => {
    const auth = requireAuth(req);
    return services.keys.register(auth.userId, parse(deviceKeySchema, req.body), requestMeta(req));
  });

  app.get('/keys/devices', async (req) => ({ items: services.keys.listOwn(requireAuth(req).userId) }));

  app.get<{ Params: { deviceId: string } }>('/keys/devices/:deviceId', async (req) => {
    requireAuth(req);
    return services.keys.get(req.params.deviceId);
  });

  app.delete<{ Params: { deviceId: string } }>('/keys/devices/:deviceId', async (req) => {
    services.keys.revoke(requireAuth(req).userId, req.params.deviceId);
    return { ok: true };
  });

  app.get<{ Params: { userId: string } }>('/keys/users/:userId', async (req) => {
    requireAuth(req);
    return { items: services.keys.listForUser(req.params.userId) };
  });
}

#!/usr/bin/env bash
# Автообновление: появился новый коммит в main — собираем рядом с работающей версией,
# переключаемся и проверяем. Новая версия не ответила — возвращаем прежнюю.
set -euo pipefail
APP="${APP:-/opt/sunnet}"
cd "$APP"
exec 9>/run/sunnet-update.lock
flock -n 9 || exit 0

git fetch -q origin main
NEW="$(git rev-parse origin/main)"
CUR="$(git rev-parse HEAD)"
BAD="$(cat .git/sunnet-bad 2>/dev/null || true)"
[ "$NEW" = "$CUR" ] && exit 0
[ "$NEW" = "$BAD" ] && exit 0 # эта версия уже не запустилась — ждём следующую

alive() { for _ in $(seq 45); do curl -fsS http://127.0.0.1:4000/api/v1/health >/dev/null 2>&1 && return 0; sleep 2; done; return 1; }
back() {
  echo "Возвращаем прежнюю версию $CUR"
  echo "$NEW" > .git/sunnet-bad
  git checkout -q -B main "$CUR"
}

echo "Обновление $CUR → $NEW"
git checkout -q -B main "$NEW"
docker image inspect messenger-omni:latest >/dev/null 2>&1 && docker tag messenger-omni:latest messenger-omni:previous
# Сборка идёт при работающем сайте; перерыв — только секунды перезапуска
if ! docker compose build omni; then back; exit 1; fi
# Перед миграциями — копия базы внутри тома (хранятся три последние)
docker compose exec -T omni node --disable-warning=ExperimentalWarning dist/db/maintain.js backup || echo "Копия не создана — продолжаем"
docker compose --profile turn up -d --remove-orphans
if alive; then
  install -m 755 deploy/update.sh /usr/local/bin/sunnet-update
  docker image prune -f >/dev/null
  echo "Готово: $NEW"
else
  docker compose logs --tail 60 omni || true
  back
  docker tag messenger-omni:previous messenger-omni:latest
  docker compose --profile turn up -d --no-build
  alive && echo "Прежняя версия снова работает"
  exit 1
fi

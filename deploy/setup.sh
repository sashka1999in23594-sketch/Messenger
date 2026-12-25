#!/usr/bin/env bash
# Установка Sunnet на свой сервер (Ubuntu/Debian). Запускать от root:
#   curl -fsSL https://raw.githubusercontent.com/sashka1999in23594-sketch/messenger/main/deploy/setup.sh | bash
#
# Что делает: ставит Docker, Nginx и Certbot; выпускает сертификат; запускает Sunnet и
# ретранслятор звонков; включает автообновление из ветки main. Повторный запуск безопасен:
# база, загруженные файлы и .env сохраняются.
set -euo pipefail

DOMAIN="${DOMAIN:-sunnet.space}"
REPO="${REPO:-https://github.com/sashka1999in23594-sketch/messenger.git}"
MAIL="${CERT_EMAIL:-sunnet.space.support@gmail.com}"
say() { printf '\n\033[1;34m▸ %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m! %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "Запустите от root: sudo bash setup.sh"
export DEBIAN_FRONTEND=noninteractive

say "Пакеты"
apt-get update -qq
apt-get install -y -qq git curl ca-certificates nginx certbot python3-certbot-nginx dnsutils openssl >/dev/null
command -v docker >/dev/null || curl -fsSL https://get.docker.com | sh
docker compose version >/dev/null 2>&1 || apt-get install -y -qq docker-compose-v2 >/dev/null || apt-get install -y -qq docker-compose-plugin >/dev/null

# Сборка на 2 ГБ памяти без подкачки обрывается
if [ "$(swapon --show --noheadings | wc -l)" = 0 ] && [ "$(free -m | awk '/^Mem/{print $2}')" -lt 3500 ]; then
  say "Файл подкачки 2 ГБ"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

say "Код"
# Уже развёрнуто — работаем в той же папке, чтобы остались .env и база
OLD_DIR="$(docker inspect messenger-omni-1 --format '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' 2>/dev/null || true)"
APP=/opt/sunnet
if [ ! -d "$APP/.git" ]; then
  git clone -q "$REPO" "$APP"
  if [ -n "$OLD_DIR" ] && [ "$OLD_DIR" != "$APP" ] && [ -f "$OLD_DIR/.env" ]; then
    cp -p "$OLD_DIR/.env" "$APP/.env"
    echo "Настройки перенесены из $OLD_DIR/.env"
  fi
fi
cd "$APP"
git fetch -q origin main && git checkout -q -B main origin/main

say "Настройки (.env)"
touch .env && chmod 600 .env
get() { sed -n "s/^$1=//p" .env | tail -1; }
put() { if grep -q "^$1=" .env; then sed -i "s|^$1=.*|$1=$2|" .env; else echo "$1=$2" >> .env; fi; }
IP="$(curl -4 -fsS https://api.ipify.org || hostname -I | awk '{print $1}')"
[ -n "$(get APP_SECRET)" ] || put APP_SECRET "$(openssl rand -base64 48 | tr -d '\n')"
[ -n "$(get TURN_SECRET)" ] || put TURN_SECRET "$(openssl rand -hex 32)"
[ -n "$(get ADMIN_USERNAMES)" ] || put ADMIN_USERNAMES sashka
put TURN_EXTERNAL_IP "$IP"
put TURN_REALM "$DOMAIN"
put TURN_URLS "turn:$DOMAIN:3478?transport=udp,turn:$DOMAIN:3478?transport=tcp"
put TRUST_PROXY 1

HOSTS=()
for h in "$DOMAIN" "www.$DOMAIN"; do
  if dig +short A "$h" @1.1.1.1 | grep -qx "$IP"; then HOSTS+=("$h"); else warn "$h пока не указывает на $IP — добавьте A-запись и запустите скрипт ещё раз"; fi
done
[ ${#HOSTS[@]} -gt 0 ] || die "Ни $DOMAIN, ни www.$DOMAIN не указывают на этот сервер ($IP)"
MAIN="${HOSTS[-1]}" # www, если он настроен
put PUBLIC_ORIGIN "https://$MAIN"
put EXTRA_ORIGINS "https://$DOMAIN"

if [ -z "$(get MAIL_SCRIPT_URL)$(get BREVO_API_KEY)$(get RESEND_API_KEY)$(get SMTP_URL)" ]; then
  warn "Почта не настроена: коды входа не отправятся. Впишите в $APP/.env те же MAIL_SCRIPT_URL и MAIL_SCRIPT_SECRET, что были на Render"
fi

say "Сборка и запуск (первый раз 3–6 минут)"
docker compose --profile turn up -d --build --remove-orphans
for i in $(seq 60); do curl -fsS http://127.0.0.1:4000/api/v1/health >/dev/null 2>&1 && break; sleep 2; [ "$i" = 60 ] && { docker compose logs --tail 40 omni; die "Sunnet не запустился"; }; done

say "Nginx и сертификат"
rm -f /etc/nginx/sites-enabled/default
# Прежние конфиги этого же домена мешали бы новому: убираем в сторону, не удаляя
for f in /etc/nginx/sites-enabled/* /etc/nginx/conf.d/*.conf; do
  [ -e "$f" ] || continue
  case "$f" in */sunnet.conf) continue ;; esac
  if grep -q "server_name.*$DOMAIN" "$f"; then mkdir -p /etc/nginx/disabled && mv "$f" "/etc/nginx/disabled/$(basename "$f").$(date +%s)"; fi
done
sed -e "s/@HOSTS@/${HOSTS[*]}/" deploy/nginx.http.conf > /etc/nginx/conf.d/sunnet.conf
nginx -t -q && systemctl reload nginx
mkdir -p /var/www/certbot
certbot certonly --webroot -w /var/www/certbot --cert-name sunnet --non-interactive --agree-tos -m "$MAIL" --expand $(printf -- '-d %s ' "${HOSTS[@]}") \
  --deploy-hook 'systemctl reload nginx'
sed -e "s/@HOSTS@/${HOSTS[*]}/g" -e "s/@MAIN@/$MAIN/g" deploy/nginx.https.conf > /etc/nginx/conf.d/sunnet.conf
nginx -t -q && systemctl reload nginx

say "Файрвол"
if command -v ufw >/dev/null && ufw status | grep -q active; then
  for r in 80/tcp 443/tcp 3478/tcp 3478/udp 49160:49260/udp; do ufw allow "$r" >/dev/null; done
fi

say "Автообновление из GitHub"
install -m 755 deploy/update.sh /usr/local/bin/sunnet-update
cat > /etc/systemd/system/sunnet-update.service <<UNIT
[Unit]
Description=Обновление Sunnet из ветки main
After=docker.service
[Service]
Type=oneshot
Environment=APP=$APP
ExecStart=/usr/local/bin/sunnet-update
UNIT
cat > /etc/systemd/system/sunnet-update.timer <<'UNIT'
[Unit]
Description=Проверка обновлений Sunnet раз в минуту
[Timer]
OnBootSec=2min
OnUnitInactiveSec=1min
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload && systemctl enable -q --now sunnet-update.timer

say "Проверка"
code() { curl -s -o /dev/null -w '%{http_code}' "$1"; }
JS="$(curl -fsS "https://$MAIN/" | grep -oE '/assets/[^"]+\.js' | head -1)"
echo "https://$MAIN/        → $(code "https://$MAIN/")"
echo "https://$MAIN$JS → $(code "https://$MAIN$JS")"
printf '\n\033[1;32m✓ Sunnet работает: https://%s\033[0m\n' "$MAIN"
echo "Новые версии из main ставятся сами. Журнал: journalctl -u sunnet-update -f"

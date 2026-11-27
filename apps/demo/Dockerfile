# Статика демо за nginx. Бэкенда у приложения нет вовсе: состояние живёт в
# памяти вкладки, поэтому образ — это ровно собранный `dist` и ничего больше.
#
# Сборка идёт ВНУТРИ образа (multi-stage), чтобы на сервере не зависеть от
# локальной версии node и от того, что кто-то забыл пересобрать перед копированием.
FROM node:22-alpine AS build
WORKDIR /app

# сначала манифесты — слой кэшируется, пока зависимости не менялись
COPY package.json ./
RUN npm install --no-audit --no-fund

COPY . .

# tsconfig.json наследует ../../tsconfig.base.json, которого в docker-контексте
# нет: контекст — это apps/demo, выше него COPY не ходит. Подменяем автономным.
RUN cp tsconfig.standalone.json tsconfig.json

# DEMO_BASE прокидывается из compose, когда демо живёт в подпути чужого сайта
ARG DEMO_BASE=/
ENV DEMO_BASE=$DEMO_BASE
RUN npm run build

# 🔴 ГАРД НА УТЕЧКУ ВНУТРИ СБОРКИ. Если клиентская строка попала в бандл, образ
# не должен собраться вообще: проверка «когда-нибудь потом на своей машине» —
# это проверка, которую однажды пропустят.
RUN node tools/verify-bundle.mjs dist

FROM nginx:1.27-alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf

# healthcheck внутри образа: Traefik и compose видят реальную готовность,
# а не «контейнер запустился»
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1

EXPOSE 80

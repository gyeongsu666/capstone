# LEFT 프론트 배포 이미지: React 빌드 → nginx가 화면을 주고 /api는 백엔드(api 서비스)로 넘긴다.
# 백엔드 저장소 compose.yaml의 web 서비스가 이 파일로 빌드한다(scripts/left.sh deploy).
FROM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# 카카오 JavaScript 키는 빌드할 때 화면 코드에 들어간다(브라우저에 공개되는 키, 카카오 사이트의 도메인 등록으로 제한)
ARG VITE_KAKAO_MAP_KEY=""
ENV VITE_KAKAO_MAP_KEY=$VITE_KAKAO_MAP_KEY \
    VITE_USE_MOCK=false \
    VITE_API_BASE_URL=/api
RUN npm run build

FROM nginx:1.27-alpine
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/dist /usr/share/nginx/html
EXPOSE 80

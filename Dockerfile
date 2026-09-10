# 纯静态站点容器：nginx 直接读镜像内的页面代码 + 数据卷里的 data/。
# 管道不在容器里跑——GitHub Actions 每天跑完后把 data/ scp 到服务器数据卷（见 daily.yml）。
FROM nginx:alpine

COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY robots.txt sitemap.xml 404.html /usr/share/nginx/html/
COPY index.html /usr/share/nginx/html/index.html
COPY assets/ /usr/share/nginx/html/assets/

# 访问统计（Cloudflare Web Analytics，免费、无 Cookie）：构建期注入 token。
# docker.yml 从仓库 Secret CF_BEACON_TOKEN 传入；未配置（本地 compose 构建）则整行删除，页面不带任何统计。
ARG CF_BEACON_TOKEN=""
RUN if [ -n "$CF_BEACON_TOKEN" ]; then \
      sed -i "s|<!--CF_BEACON-->|<script defer src='https://static.cloudflareinsights.com/beacon.min.js' data-cf-beacon='{\"token\": \"$CF_BEACON_TOKEN\"}'></script>|" /usr/share/nginx/html/index.html; \
    else \
      sed -i "/<!--CF_BEACON-->/d" /usr/share/nginx/html/index.html; \
    fi

EXPOSE 80

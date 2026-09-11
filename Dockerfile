# 纯静态站点容器：nginx 直接读镜像内的页面代码 + 数据卷里的 data/。
# 管道不在容器里跑——GitHub Actions 每天跑完后把 data/ scp 到服务器数据卷（见 daily.yml）。
FROM nginx:alpine

COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY robots.txt sitemap.xml 404.html /usr/share/nginx/html/
COPY index.html /usr/share/nginx/html/index.html
COPY assets/ /usr/share/nginx/html/assets/

EXPOSE 80

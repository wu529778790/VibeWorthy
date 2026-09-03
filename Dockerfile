# 站点 + 每日管道一体容器：nginx 提供静态服务，busybox crond 每天 04:00（北京时间）跑 pipeline。
# 镜像只含代码（不可变）；全部可变产物（data/ 快照 + RSS）都在 ./data 数据卷里。
FROM node:24-alpine

RUN apk add --no-cache nginx tzdata \
    && ln -sf /usr/share/zoneinfo/Asia/Shanghai /etc/localtime \
    && ln -sf /dev/stdout /var/log/nginx/access.log \
    && ln -sf /dev/stderr /var/log/nginx/error.log

WORKDIR /srv/app
COPY . .
COPY docker/nginx.conf /etc/nginx/http.d/default.conf
COPY docker/crontab /etc/crontabs/root
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

EXPOSE 80
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["nginx", "-g", "daemon off;"]

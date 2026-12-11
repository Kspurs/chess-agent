# Database migrations

按文件名前缀顺序执行迁移。当前 MVP 只有初始 schema：

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migrations/001_initial.sql
```

部署系统应在启动新版本前只运行一次迁移，并记录执行版本。不要由每个应用副本在启动时
并发执行 DDL。

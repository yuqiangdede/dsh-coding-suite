# 证据采集和验收

## 版本与迁移来源

- 用 Maven Central 版本元数据定位候选，并检查 GA 的实际制品和官方发布说明。对 Boot 项目读取目标版本 `spring-boot-dependencies` 的 `spring-framework.version`，再查对应版本 `https://docs.spring.io/spring-boot/<major.minor>/system-requirements.html` 的 Java/Maven/Servlet 要求。版本源不可达时保留最后核验日期与尝试结果。[Framework 版本元数据](https://repo.maven.apache.org/maven2/org/springframework/spring-core/maven-metadata.xml) · [Boot BOM 目录](https://repo.maven.apache.org/maven2/org/springframework/boot/spring-boot-dependencies/) · [Boot 发布说明](https://github.com/spring-projects/spring-boot/releases)
- 对从当前版本到目标版本经过的 Boot 和 Framework 主、次版本，核对迁移指南及发布说明中的 API 移除、改包和默认行为。Java 21 更新号按实际采用的发行商核验。[Boot 3.0 迁移](https://github.com/spring-projects/spring-boot/wiki/Spring-Boot-3.0-Migration-Guide) · [Boot 4.0 迁移](https://github.com/spring-projects/spring-boot/wiki/Spring-Boot-4.0-Migration-Guide) · [Boot 版本说明索引](https://github.com/spring-projects/spring-boot/wiki) · [Framework 版本说明](https://github.com/spring-projects/spring-framework/wiki) · [JDK 21 迁移指南](https://docs.oracle.com/en/java/javase/21/migrate/migrating-jdk-8-later-jdk-releases.html)

## 采集命令

优先遵循仓库与用户的 Maven 命令和代理约定。以下以 `mvn` 表示实际入口。PowerShell 中带点的 `-D` 参数整体加引号。只读分析使用现成报告和制品。以下构建、工具和联网解析命令在方案确认后按授权执行，文件型证据遵循项目登记的任务工作区。

| 证据 | 命令或做法 |
| --- | --- |
| 环境与模块 | `git rev-parse --short HEAD`、`mvn -version`、读取根 POM 和各子模块 |
| Maven 解析 | `mvn -B -ntp help:effective-pom`、`mvn -B -ntp dependency:tree '-Dverbose'`，核对实际模块和 profile。若插件前缀解析失败，按仓库配置或本地缓存的版本调用完整插件坐标。仍无法解析时，用有效 POM 和制品清单继续分析，并记录依赖树缺失 |
| 源码和 JAR | 用 `rg` 搜索 Servlet/annotation、旧 API、显式版本和自动配置资源。用 `javap -classpath <jar> <class>` 查签名，用 JDK 21 的 `jdeps --multi-release 21 --jdk-internals` 查内部 API 引用 |
| 构建及产物 | `mvn -B -ntp clean verify`，阅读测试报告与执行数。用 `jar tf <artifact>` 比对 WAR `WEB-INF/lib` 或可执行 JAR `BOOT-INF/lib`；核对平台提供的容器类和 JDK。Java 21 自有类的字节码 major version 为 65 |

## 运行验收

- **启动和交付**。用目标 JDK 和真实入口运行产物，验证容器版本、配置加载、健康检查、启动与停止。首次跨代交付使用包含完整运行依赖的全量制品，验证前端 profile、同代增量包和回滚。
- **接口契约**。对照基线确认路由、认证、会话、头和 Cookie、状态码、上传下载、JSON 和 WebSocket。替换 Jackson 或 Redis 序列化时，验证历史样例和滚动升级涉及的双向读取。
- **数据和集成**。对启用的 DB、Redis、MQ 和 SDK 验证驱动/协议、事务和分页、锁、重连与告警链路，记录可重现结果。区分测试未执行、环境不可用和测试失败。

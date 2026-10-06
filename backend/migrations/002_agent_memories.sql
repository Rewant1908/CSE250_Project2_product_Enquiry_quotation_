-- 002_agent_memories.sql — durable agent memory (Milestone 1)
--
-- Replaces the backend/memory/**/*.MEMORY.md files, which live on the
-- container's ephemeral disk (lost on every Railway redeploy and not shared
-- between replicas).
--
--   scope     : 'project' | 'user' | 'local'
--   username  : owning user for scope='user'; 'system' otherwise
--
-- Milestone 2 will add organization_id to this table (tenant scoping).

CREATE TABLE IF NOT EXISTS `agent_memories` (
  `memory_id`   INT UNSIGNED  NOT NULL AUTO_INCREMENT,
  `scope`       ENUM('project','user','local') NOT NULL,
  `agent_name`  VARCHAR(64)   NOT NULL,
  `username`    VARCHAR(100)  NOT NULL DEFAULT 'system',
  `content`     MEDIUMTEXT    NOT NULL,
  `created_at`  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `updated_at`  TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`memory_id`),
  UNIQUE KEY `uq_agent_memory` (`scope`, `username`, `agent_name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

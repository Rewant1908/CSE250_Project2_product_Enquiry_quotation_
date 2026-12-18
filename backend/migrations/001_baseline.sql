-- 001_baseline.sql — schema baseline (Milestone 1)
--
-- Generated from the live kt_impex schema with mariadb-dump --no-data
-- (DEFINER clauses and AUTO_INCREMENT counters stripped).
-- It captures database/schema.sql + all legacy migration_v2..v5 changes.
--
-- Existing databases that already have these tables are *adopted*: the runner
-- records this version as applied without executing it. Fresh databases run it.
-- Never edit this file — add a new numbered migration instead.

/*!40103 SET @OLD_TIME_ZONE=@@TIME_ZONE */;
/*!40103 SET TIME_ZONE='+00:00' */;
/*!40014 SET @OLD_UNIQUE_CHECKS=@@UNIQUE_CHECKS, UNIQUE_CHECKS=0 */;
/*!40014 SET @OLD_FOREIGN_KEY_CHECKS=@@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS=0 */;
/*!40101 SET @OLD_SQL_MODE=@@SQL_MODE, SQL_MODE='NO_AUTO_VALUE_ON_ZERO' */;
/*!40111 SET @OLD_SQL_NOTES=@@SQL_NOTES, SQL_NOTES=0 */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `app_settings` (
  `setting_key` varchar(64) NOT NULL,
  `setting_value` varchar(255) NOT NULL,
  `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`setting_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `bales` (
  `bale_id` int(11) NOT NULL AUTO_INCREMENT,
  `bale_code` varchar(40) NOT NULL,
  `supplier_id` int(11) DEFAULT NULL,
  `factory_name` varchar(150) DEFAULT NULL,
  `arrival_date` date NOT NULL,
  `purchase_cost` decimal(12,2) NOT NULL,
  `transport_cost` decimal(12,2) NOT NULL DEFAULT 0.00,
  `total_rolls` int(11) NOT NULL,
  `fabric_category` varchar(100) NOT NULL,
  `purchase_invoice` varchar(100) DEFAULT NULL,
  `status` enum('received','opened','partially_sold','sold_out','returned') NOT NULL DEFAULT 'received',
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`bale_id`),
  UNIQUE KEY `uq_bale_code` (`bale_code`),
  KEY `idx_bale_supplier` (`supplier_id`),
  KEY `idx_bale_arrival` (`arrival_date`),
  CONSTRAINT `fk_bale_supplier` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers` (`supplier_id`) ON DELETE SET NULL,
  CONSTRAINT `chk_bale_cost` CHECK (`purchase_cost` >= 0 and `transport_cost` >= 0),
  CONSTRAINT `chk_bale_rolls` CHECK (`total_rolls` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `customers` (
  `customer_id` int(11) NOT NULL AUTO_INCREMENT,
  `customer_name` varchar(150) NOT NULL,
  `contact_phone` varchar(20) DEFAULT NULL,
  `email` varchar(254) DEFAULT NULL,
  PRIMARY KEY (`customer_id`),
  CONSTRAINT `chk_customer_email_fmt` CHECK (`email` is null or `email` like '%@%.%')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `dispatches` (
  `dispatch_id` int(11) NOT NULL AUTO_INCREMENT,
  `order_id` int(11) NOT NULL,
  `vehicle_number` varchar(30) DEFAULT NULL,
  `driver_name` varchar(100) DEFAULT NULL,
  `tracking_number` varchar(100) DEFAULT NULL,
  `dispatch_date` date NOT NULL,
  `expected_delivery` date DEFAULT NULL,
  `delivery_status` enum('preparing','in_transit','out_for_delivery','delivered','returned') NOT NULL DEFAULT 'preparing',
  `notes` varchar(500) DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`dispatch_id`),
  KEY `idx_dispatch_order` (`order_id`),
  CONSTRAINT `fk_dispatch_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`order_id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `inventory_movements` (
  `movement_id` int(11) NOT NULL AUTO_INCREMENT,
  `than_id` int(11) DEFAULT NULL,
  `movement_type` enum('stock_in','stock_out','transfer','return','adjustment','damage') NOT NULL,
  `quantity` decimal(10,2) NOT NULL,
  `from_location` varchar(80) DEFAULT NULL,
  `to_location` varchar(80) DEFAULT NULL,
  `reference_type` varchar(40) DEFAULT NULL,
  `reference_id` int(11) DEFAULT NULL,
  `notes` varchar(500) DEFAULT NULL,
  `movement_date` timestamp NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`movement_id`),
  KEY `idx_move_than` (`than_id`),
  KEY `idx_move_type` (`movement_type`),
  KEY `idx_move_date` (`movement_date`),
  KEY `idx_im_than_date` (`than_id`,`movement_date`),
  KEY `idx_im_type` (`movement_type`),
  CONSTRAINT `fk_move_than` FOREIGN KEY (`than_id`) REFERENCES `thans` (`than_id`) ON DELETE SET NULL,
  CONSTRAINT `chk_move_qty` CHECK (`quantity` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb3 */ ;
/*!50003 SET character_set_results = utf8mb3 */ ;
/*!50003 SET collation_connection  = utf8mb3_general_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_AUTO_CREATE_USER,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50003 TRIGGER `trg_update_movement_speed_after_stock_out`
AFTER INSERT ON `inventory_movements`
FOR EACH ROW
BEGIN
    DECLARE v_last_out DATE;
    DECLARE v_days     INT DEFAULT 9999;
    DECLARE v_speed    ENUM('new','slow','medium','fast','dead');

    IF NEW.movement_type = 'stock_out' AND NEW.than_id IS NOT NULL THEN
        
        SELECT DATE(MAX(movement_date))
        INTO v_last_out
        FROM inventory_movements
        WHERE than_id = NEW.than_id
          AND movement_type = 'stock_out';

        SET v_days = DATEDIFF(CURDATE(), v_last_out);

        IF    v_days >= 90 THEN SET v_speed = 'dead';
        ELSEIF v_days >= 45 THEN SET v_speed = 'slow';
        ELSEIF v_days >= 14 THEN SET v_speed = 'medium';
        ELSE                     SET v_speed = 'fast';
        END IF;

        UPDATE thans
        SET movement_speed = v_speed,
            updated_at     = current_timestamp()
        WHERE than_id = NEW.than_id;
    END IF;
END */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `invoices` (
  `invoice_id` int(11) NOT NULL AUTO_INCREMENT,
  `order_id` int(11) NOT NULL,
  `retailer_id` int(11) DEFAULT NULL,
  `invoice_number` varchar(60) NOT NULL,
  `invoice_date` date NOT NULL,
  `due_date` date NOT NULL,
  `total_amount` decimal(15,2) NOT NULL,
  `amount_paid` decimal(15,2) NOT NULL DEFAULT 0.00,
  `status` enum('unpaid','partial','paid','overdue') NOT NULL DEFAULT 'unpaid',
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`invoice_id`),
  UNIQUE KEY `uq_invoice_number` (`invoice_number`),
  KEY `idx_invoice_order` (`order_id`),
  KEY `idx_invoice_retailer` (`retailer_id`),
  KEY `idx_invoice_due` (`due_date`),
  CONSTRAINT `fk_invoice_order` FOREIGN KEY (`order_id`) REFERENCES `orders` (`order_id`),
  CONSTRAINT `fk_invoice_retailer` FOREIGN KEY (`retailer_id`) REFERENCES `retailers` (`retailer_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `orders` (
  `order_id` int(11) NOT NULL AUTO_INCREMENT,
  `quotation_id` int(11) NOT NULL,
  `customer_id` int(11) DEFAULT NULL,
  `retailer_id` int(11) DEFAULT NULL,
  `status` enum('confirmed','processing','packed','dispatched','delivered','cancelled') NOT NULL DEFAULT 'confirmed',
  `expected_dispatch` date DEFAULT NULL,
  `notes` varchar(500) DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`order_id`),
  KEY `idx_order_quotation` (`quotation_id`),
  KEY `idx_order_status` (`status`),
  KEY `fk_order_customer` (`customer_id`),
  KEY `fk_order_retailer` (`retailer_id`),
  CONSTRAINT `fk_order_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`customer_id`) ON DELETE SET NULL,
  CONSTRAINT `fk_order_quotation` FOREIGN KEY (`quotation_id`) REFERENCES `quotations` (`quotation_id`),
  CONSTRAINT `fk_order_retailer` FOREIGN KEY (`retailer_id`) REFERENCES `retailers` (`retailer_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `password_resets` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `user_id` int(11) NOT NULL,
  `token` varchar(64) NOT NULL,
  `expires_at` datetime NOT NULL,
  `created_at` datetime DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `token` (`token`),
  KEY `idx_token` (`token`),
  KEY `idx_user` (`user_id`),
  CONSTRAINT `password_resets_ibfk_1` FOREIGN KEY (`user_id`) REFERENCES `users` (`user_id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `payments` (
  `payment_id` int(11) NOT NULL AUTO_INCREMENT,
  `invoice_id` int(11) NOT NULL,
  `retailer_id` int(11) DEFAULT NULL,
  `amount_paid` decimal(15,2) NOT NULL,
  `payment_date` date NOT NULL,
  `mode` enum('cash','bank','upi','cheque','mixed') NOT NULL DEFAULT 'cash',
  `reference_number` varchar(100) DEFAULT NULL,
  `notes` varchar(300) DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`payment_id`),
  KEY `idx_payment_invoice` (`invoice_id`),
  KEY `idx_payment_retailer` (`retailer_id`),
  CONSTRAINT `fk_payment_invoice` FOREIGN KEY (`invoice_id`) REFERENCES `invoices` (`invoice_id`),
  CONSTRAINT `fk_payment_retailer` FOREIGN KEY (`retailer_id`) REFERENCES `retailers` (`retailer_id`) ON DELETE SET NULL,
  CONSTRAINT `chk_payment_amount` CHECK (`amount_paid` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `products` (
  `product_id` int(11) NOT NULL AUTO_INCREMENT,
  `product_name` varchar(150) NOT NULL,
  `category` enum('Suiting','Shirting','Dress Material','Furnishing','Denim','Knitwear','Cotton','Synthetic','Printed') NOT NULL,
  `base_price` decimal(10,2) NOT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`product_id`),
  KEY `idx_product_category` (`category`),
  CONSTRAINT `chk_product_price` CHECK (`base_price` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `quotation_items` (
  `item_id` int(11) NOT NULL AUTO_INCREMENT,
  `quotation_id` int(11) DEFAULT NULL,
  `product_id` int(11) DEFAULT NULL,
  `than_id` int(11) DEFAULT NULL,
  `quantity` decimal(10,2) NOT NULL,
  `unit_price_at_time` decimal(10,2) NOT NULL,
  PRIMARY KEY (`item_id`),
  KEY `idx_qi_quotation` (`quotation_id`),
  KEY `idx_qi_product` (`product_id`),
  KEY `idx_qi_than` (`than_id`),
  CONSTRAINT `fk_qi_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`product_id`),
  CONSTRAINT `fk_qi_quotation` FOREIGN KEY (`quotation_id`) REFERENCES `quotations` (`quotation_id`) ON DELETE CASCADE,
  CONSTRAINT `fk_qi_than` FOREIGN KEY (`than_id`) REFERENCES `thans` (`than_id`) ON DELETE SET NULL,
  CONSTRAINT `chk_qty` CHECK (`quantity` > 0),
  CONSTRAINT `chk_unit_price` CHECK (`unit_price_at_time` > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `quotations` (
  `quotation_id` int(11) NOT NULL AUTO_INCREMENT,
  `quotation_number` varchar(20) DEFAULT NULL COMMENT 'Human-readable ref: KTQ-YYYY-000001. Set by app after INSERT.',
  `customer_id` int(11) DEFAULT NULL,
  `user_id` int(11) DEFAULT NULL,
  `status` enum('draft','pending','sent','accepted','declined') NOT NULL DEFAULT 'draft' COMMENT 'Lifecycle: draft→sent→accepted|declined. pending=legacy alias for draft.',
  `total_amount` decimal(15,2) DEFAULT 0.00,
  `decline_reason` varchar(500) DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`quotation_id`),
  UNIQUE KEY `quotation_number` (`quotation_number`),
  KEY `idx_quot_customer` (`customer_id`),
  KEY `idx_quot_user` (`user_id`),
  CONSTRAINT `fk_quot_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`customer_id`),
  CONSTRAINT `fk_quot_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`user_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb3 */ ;
/*!50003 SET character_set_results = utf8mb3 */ ;
/*!50003 SET collation_connection  = utf8mb3_general_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_AUTO_CREATE_USER,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50003 TRIGGER `trg_quotation_accepted_stock_deduct`
AFTER UPDATE ON `quotations`
FOR EACH ROW
BEGIN
    
    IF NEW.status = 'accepted' AND OLD.status <> 'accepted' THEN

        
        BEGIN
            DECLARE done         INT DEFAULT FALSE;
            DECLARE v_qi_id      INT;
            DECLARE v_than_id    INT;
            DECLARE v_prod_id    INT;
            DECLARE v_qty        DECIMAL(10,2);
            DECLARE v_unit_price DECIMAL(10,2);
            DECLARE v_cost       DECIMAL(10,2) DEFAULT 0.00;
            DECLARE v_loc        VARCHAR(80);

            DECLARE cur CURSOR FOR
                SELECT item_id, than_id, product_id, quantity, unit_price_at_time
                FROM quotation_items
                WHERE quotation_id = NEW.quotation_id
                  AND than_id IS NOT NULL;

            DECLARE CONTINUE HANDLER FOR NOT FOUND SET done = TRUE;

            OPEN cur;
            item_loop: LOOP
                FETCH cur INTO v_qi_id, v_than_id, v_prod_id, v_qty, v_unit_price;
                IF done THEN LEAVE item_loop; END IF;

                
                SELECT cost_per_meter, warehouse_location
                INTO v_cost, v_loc
                FROM thans
                WHERE than_id = v_than_id
                LIMIT 1;

                
                INSERT INTO transactions
                    (retailer_id, quotation_id, than_id, product_id,
                     quantity, price, discount, payment_method,
                     cost_per_meter_at_sale, margin, transaction_date)
                SELECT
                    r.retailer_id,
                    NEW.quotation_id,
                    v_than_id,
                    v_prod_id,
                    v_qty,
                    v_unit_price,
                    0.00,
                    'cash',     
                    v_cost,
                    0.00,       
                    CURDATE()
                FROM customers c
                LEFT JOIN retailers r ON r.customer_id = c.customer_id
                WHERE c.customer_id = NEW.customer_id
                LIMIT 1;

                
                UPDATE thans
                SET remaining_stock = GREATEST(remaining_stock - v_qty, 0),
                    updated_at      = current_timestamp()
                WHERE than_id = v_than_id;

                
                UPDATE thans
                SET status     = 'sold_out',
                    updated_at = current_timestamp()
                WHERE than_id = v_than_id
                  AND remaining_stock = 0;

                
                INSERT INTO inventory_movements
                    (than_id, movement_type, quantity, from_location, to_location,
                     reference_type, reference_id, notes, movement_date)
                VALUES
                    (v_than_id, 'stock_out', v_qty, v_loc, NULL,
                     'quotation', NEW.quotation_id,
                     CONCAT('Auto stock-out: quotation #', NEW.quotation_id, ' accepted'),
                     current_timestamp());

            END LOOP;
            CLOSE cur;
        END;

    END IF;
END */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `retailer_embeddings` (
  `embedding_id` int(11) NOT NULL AUTO_INCREMENT,
  `retailer_id` int(11) NOT NULL,
  `embedding_model` varchar(64) NOT NULL DEFAULT 'text-embedding-3-small',
  `embedding_json` longtext NOT NULL COMMENT 'JSON array of floats: [0.023, -0.14, ...]',
  `input_text` text DEFAULT NULL COMMENT 'The text that was embedded — for re-embedding / debug.',
  `created_at` datetime NOT NULL DEFAULT current_timestamp(),
  `updated_at` datetime NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`embedding_id`),
  UNIQUE KEY `uq_retailer_model` (`retailer_id`,`embedding_model`),
  KEY `idx_embeddings_retailer` (`retailer_id`),
  CONSTRAINT `fk_embeddings_retailer` FOREIGN KEY (`retailer_id`) REFERENCES `retailers` (`retailer_id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='Phase 6: retailer preference embeddings for semantic similarity search.';
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `retailers` (
  `retailer_id` int(11) NOT NULL AUTO_INCREMENT,
  `customer_id` int(11) DEFAULT NULL,
  `shop_name` varchar(150) NOT NULL,
  `contact_person` varchar(150) DEFAULT NULL,
  `phone` varchar(20) DEFAULT NULL,
  `market_location` varchar(150) DEFAULT NULL,
  `preferred_categories` varchar(255) DEFAULT NULL,
  `preferred_categories_json` longtext CHARACTER SET utf8mb4 COLLATE utf8mb4_bin DEFAULT NULL COMMENT 'Weighted category preferences e.g. [{"category":"Cotton","weight":0.7}]' CHECK (json_valid(`preferred_categories_json`)),
  `payment_pattern` enum('advance','on_delivery','credit_good','credit_slow','risky') DEFAULT 'on_delivery',
  `average_order_size` decimal(12,2) DEFAULT NULL,
  `seasonal_trends` text DEFAULT NULL,
  `outstanding_balance` decimal(12,2) NOT NULL DEFAULT 0.00,
  `is_deleted` tinyint(1) NOT NULL DEFAULT 0 COMMENT 'Soft delete flag. 1 = deleted.',
  `deleted_at` datetime DEFAULT NULL,
  `deleted_by` int(11) DEFAULT NULL COMMENT 'user_id who deleted this row.',
  `preferred_price_segment` enum('budget','mid','premium','mixed') DEFAULT 'mixed',
  `notes` text DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  `assigned_user_id` int(11) DEFAULT NULL COMMENT 'FK → users.user_id — salesperson who owns this retailer account.',
  `whatsapp_number` varchar(24) DEFAULT NULL COMMENT 'Dealer WhatsApp number in digits, e.g. 97798XXXXXXXX',
  PRIMARY KEY (`retailer_id`),
  KEY `idx_retailer_customer` (`customer_id`),
  KEY `idx_retailer_market` (`market_location`),
  KEY `idx_retailers_deleted` (`is_deleted`),
  KEY `idx_retailers_assigned_user` (`assigned_user_id`),
  KEY `idx_retailer_user` (`assigned_user_id`),
  KEY `idx_retailers_whatsapp_number` (`whatsapp_number`),
  CONSTRAINT `fk_retailer_customer` FOREIGN KEY (`customer_id`) REFERENCES `customers` (`customer_id`) ON DELETE SET NULL,
  CONSTRAINT `fk_retailer_user` FOREIGN KEY (`assigned_user_id`) REFERENCES `users` (`user_id`) ON DELETE SET NULL,
  CONSTRAINT `fk_retailers_assigned_user` FOREIGN KEY (`assigned_user_id`) REFERENCES `users` (`user_id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `suppliers` (
  `supplier_id` int(11) NOT NULL AUTO_INCREMENT,
  `supplier_name` varchar(150) NOT NULL,
  `factory_name` varchar(150) DEFAULT NULL,
  `product_specialization` varchar(150) DEFAULT NULL,
  `quality_rating` decimal(3,2) DEFAULT NULL,
  `delay_frequency` enum('low','medium','high') DEFAULT 'medium',
  `price_range` varchar(80) DEFAULT NULL,
  `popular_categories` varchar(255) DEFAULT NULL,
  `return_issues` text DEFAULT NULL,
  `trend_alignment` enum('weak','average','strong') DEFAULT 'average',
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `is_deleted` tinyint(1) NOT NULL DEFAULT 0 COMMENT 'Soft delete flag. 1 = deleted.',
  `deleted_at` datetime DEFAULT NULL,
  `deleted_by` int(11) DEFAULT NULL COMMENT 'user_id who deleted this row.',
  PRIMARY KEY (`supplier_id`),
  UNIQUE KEY `uq_supplier_name` (`supplier_name`),
  KEY `idx_suppliers_deleted` (`is_deleted`),
  CONSTRAINT `chk_supplier_quality` CHECK (`quality_rating` is null or `quality_rating` >= 0 and `quality_rating` <= 5)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `thans` (
  `than_id` int(11) NOT NULL AUTO_INCREMENT,
  `than_code` varchar(40) NOT NULL,
  `bale_id` int(11) DEFAULT NULL,
  `product_id` int(11) DEFAULT NULL,
  `fabric_type` varchar(100) NOT NULL,
  `color` varchar(80) DEFAULT NULL,
  `design` varchar(120) DEFAULT NULL,
  `gsm` int(11) DEFAULT NULL,
  `meter_length` decimal(10,2) NOT NULL DEFAULT 17.00,
  `cost_per_meter` decimal(10,2) NOT NULL,
  `selling_price` decimal(10,2) NOT NULL,
  `remaining_stock` decimal(10,2) NOT NULL,
  `warehouse_location` varchar(80) DEFAULT NULL,
  `movement_speed` enum('new','slow','medium','fast','dead') NOT NULL DEFAULT 'new',
  `status` enum('available','reserved','sold_out','damaged','returned') NOT NULL DEFAULT 'available',
  `image_url` varchar(500) DEFAULT NULL,
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`than_id`),
  UNIQUE KEY `uq_than_code` (`than_code`),
  KEY `idx_than_bale` (`bale_id`),
  KEY `idx_than_product` (`product_id`),
  KEY `idx_than_location` (`warehouse_location`),
  KEY `idx_than_speed` (`movement_speed`),
  KEY `idx_thans_speed_status` (`movement_speed`,`status`),
  KEY `idx_thans_stock` (`remaining_stock`),
  CONSTRAINT `fk_than_bale` FOREIGN KEY (`bale_id`) REFERENCES `bales` (`bale_id`) ON DELETE SET NULL,
  CONSTRAINT `fk_than_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`product_id`) ON DELETE SET NULL,
  CONSTRAINT `chk_than_meter_length` CHECK (`meter_length` > 0),
  CONSTRAINT `chk_than_remaining` CHECK (`remaining_stock` >= 0),
  CONSTRAINT `chk_than_prices` CHECK (`cost_per_meter` >= 0 and `selling_price` >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `transactions` (
  `transaction_id` int(11) NOT NULL AUTO_INCREMENT,
  `retailer_id` int(11) DEFAULT NULL,
  `quotation_id` int(11) DEFAULT NULL,
  `than_id` int(11) DEFAULT NULL,
  `product_id` int(11) DEFAULT NULL,
  `quantity` decimal(10,2) NOT NULL,
  `price` decimal(10,2) NOT NULL,
  `cost_per_meter_at_sale` decimal(10,2) DEFAULT NULL COMMENT 'Snapshot of cost_per_meter at time of sale for accurate margin replay',
  `discount` decimal(10,2) NOT NULL DEFAULT 0.00,
  `payment_method` enum('cash','bank','upi','credit','mixed') DEFAULT 'cash',
  `margin` decimal(12,2) NOT NULL DEFAULT 0.00,
  `payment_status` enum('paid','pending','partial') NOT NULL DEFAULT 'paid',
  `notes` varchar(500) DEFAULT NULL,
  `transaction_date` date NOT NULL,
  `season` enum('summer','monsoon','winter','spring') DEFAULT NULL COMMENT 'Season at time of transaction for demand pattern analysis',
  `festival_name` varchar(40) DEFAULT NULL COMMENT 'Festival period e.g. Dashain, Tihar, Eid, Diwali, NULL if none',
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `sale_date` date GENERATED ALWAYS AS (`transaction_date`) VIRTUAL,
  PRIMARY KEY (`transaction_id`),
  KEY `idx_txn_retailer` (`retailer_id`),
  KEY `idx_txn_than` (`than_id`),
  KEY `idx_txn_product` (`product_id`),
  KEY `idx_txn_date` (`transaction_date`),
  KEY `fk_txn_quotation` (`quotation_id`),
  KEY `idx_tx_retailer_date` (`retailer_id`,`transaction_date`),
  KEY `idx_tx_product` (`product_id`),
  CONSTRAINT `fk_transactions_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`product_id`) ON DELETE SET NULL,
  CONSTRAINT `fk_txn_product` FOREIGN KEY (`product_id`) REFERENCES `products` (`product_id`) ON DELETE SET NULL,
  CONSTRAINT `fk_txn_quotation` FOREIGN KEY (`quotation_id`) REFERENCES `quotations` (`quotation_id`) ON DELETE SET NULL,
  CONSTRAINT `fk_txn_retailer` FOREIGN KEY (`retailer_id`) REFERENCES `retailers` (`retailer_id`) ON DELETE SET NULL,
  CONSTRAINT `fk_txn_than` FOREIGN KEY (`than_id`) REFERENCES `thans` (`than_id`) ON DELETE SET NULL,
  CONSTRAINT `chk_txn_amounts` CHECK (`quantity` > 0 and `price` >= 0 and `discount` >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!50003 SET @saved_cs_client      = @@character_set_client */ ;
/*!50003 SET @saved_cs_results     = @@character_set_results */ ;
/*!50003 SET @saved_col_connection = @@collation_connection */ ;
/*!50003 SET character_set_client  = utf8mb3 */ ;
/*!50003 SET character_set_results = utf8mb3 */ ;
/*!50003 SET collation_connection  = utf8mb3_general_ci */ ;
/*!50003 SET @saved_sql_mode       = @@sql_mode */ ;
/*!50003 SET sql_mode              = 'STRICT_TRANS_TABLES,ERROR_FOR_DIVISION_BY_ZERO,NO_AUTO_CREATE_USER,NO_ENGINE_SUBSTITUTION' */ ;
DELIMITER ;;
/*!50003 CREATE*/ /*!50003 TRIGGER `trg_transaction_margin_before_insert`
BEFORE INSERT ON `transactions`
FOR EACH ROW
BEGIN
    DECLARE v_cost DECIMAL(10,2) DEFAULT 0.00;

    
    IF NEW.cost_per_meter_at_sale IS NOT NULL THEN
        SET v_cost = NEW.cost_per_meter_at_sale;
    ELSEIF NEW.than_id IS NOT NULL THEN
        SELECT cost_per_meter INTO v_cost
        FROM thans
        WHERE than_id = NEW.than_id
        LIMIT 1;

        
        SET NEW.cost_per_meter_at_sale = v_cost;
    END IF;

    
    SET NEW.margin = ROUND((NEW.price - v_cost) * NEW.quantity - NEW.discount, 2);
END */;;
DELIMITER ;
/*!50003 SET sql_mode              = @saved_sql_mode */ ;
/*!50003 SET character_set_client  = @saved_cs_client */ ;
/*!50003 SET character_set_results = @saved_cs_results */ ;
/*!50003 SET collation_connection  = @saved_col_connection */ ;
/*!40101 SET @saved_cs_client     = @@character_set_client */;
/*!40101 SET character_set_client = utf8mb4 */;
CREATE TABLE `users` (
  `user_id` int(11) NOT NULL AUTO_INCREMENT,
  `username` varchar(50) NOT NULL,
  `password` varchar(255) NOT NULL DEFAULT '',
  `email` varchar(254) DEFAULT NULL,
  `role` enum('admin','user') NOT NULL DEFAULT 'user',
  `created_at` timestamp NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`user_id`),
  UNIQUE KEY `uq_username` (`username`),
  UNIQUE KEY `uq_user_email` (`email`),
  CONSTRAINT `chk_user_email_fmt` CHECK (`email` is null or `email` like '%@%.%')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
/*!40101 SET character_set_client = @saved_cs_client */;
/*!40103 SET TIME_ZONE=@OLD_TIME_ZONE */;

/*!40101 SET SQL_MODE=@OLD_SQL_MODE */;
/*!40014 SET FOREIGN_KEY_CHECKS=@OLD_FOREIGN_KEY_CHECKS */;
/*!40014 SET UNIQUE_CHECKS=@OLD_UNIQUE_CHECKS */;
/*!40111 SET SQL_NOTES=@OLD_SQL_NOTES */;


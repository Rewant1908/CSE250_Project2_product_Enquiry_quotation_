// 013_acid_constraints.js — Database-level ACID safeguards for Dealer <-> Admin consistency
//
// Upgrades quotation acceptance trigger so MariaDB itself:
//   1. Blocks accepting a quotation if any referenced `than_id` is not `'available'`
//      or has insufficient `remaining_stock` (replaces silent GREATEST(..., 0) clamping).
//   2. Records actual margin on auto-created `transactions`.
//   3. Enforces immutable terminal transitions on `quotations` via `BEFORE UPDATE` trigger
//      so `'accepted'` quotations cannot be silently reverted and `'declined'` cannot flip directly.

export async function up(conn, { log = console.log } = {}) {
    log('[migrate] 013_acid_constraints: hardening quotation/stock database triggers...')

    await conn.query(`DROP TRIGGER IF EXISTS trg_quotation_accepted_stock_deduct;`)
    await conn.query(`
        CREATE TRIGGER trg_quotation_accepted_stock_deduct
        AFTER UPDATE ON quotations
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
                    DECLARE v_rem        DECIMAL(10,2) DEFAULT 0.00;
                    DECLARE v_status     VARCHAR(20)   DEFAULT '';
                    DECLARE v_loc        VARCHAR(80);
                    DECLARE v_retailer   INT           DEFAULT NULL;

                    DECLARE cur CURSOR FOR
                        SELECT item_id, than_id, product_id, quantity, unit_price_at_time
                        FROM quotation_items
                        WHERE quotation_id = NEW.quotation_id
                          AND than_id IS NOT NULL
                        ORDER BY than_id ASC, item_id ASC;

                    DECLARE CONTINUE HANDLER FOR NOT FOUND SET done = TRUE;

                    OPEN cur;
                    item_loop: LOOP
                        FETCH cur INTO v_qi_id, v_than_id, v_prod_id, v_qty, v_unit_price;
                        IF done THEN LEAVE item_loop; END IF;

                        SELECT cost_per_meter, remaining_stock, status, warehouse_location
                        INTO v_cost, v_rem, v_status, v_loc
                        FROM thans
                        WHERE than_id = v_than_id
                          AND organization_id = NEW.organization_id
                        LIMIT 1;

                        IF v_status IS NULL OR v_status = '' THEN
                            SIGNAL SQLSTATE '45000'
                                SET MESSAGE_TEXT = 'Referenced roll/than does not exist in quotation organization';
                        END IF;

                        IF v_status <> 'available' THEN
                            SIGNAL SQLSTATE '45000'
                                SET MESSAGE_TEXT = 'Cannot accept quotation: referenced roll/than is not available for sale';
                        END IF;

                        IF v_rem < v_qty THEN
                            SIGNAL SQLSTATE '45000'
                                SET MESSAGE_TEXT = 'Cannot accept quotation: insufficient remaining_stock on referenced roll/than';
                        END IF;

                        SET v_retailer = NULL;
                        SELECT r.retailer_id INTO v_retailer
                        FROM customers c
                        LEFT JOIN retailers r
                          ON (r.customer_id = c.customer_id OR r.shop_name = c.customer_name)
                         AND r.organization_id = NEW.organization_id
                        WHERE c.customer_id = NEW.customer_id
                          AND c.organization_id = NEW.organization_id
                        LIMIT 1;

                        INSERT INTO transactions
                            (organization_id, retailer_id, quotation_id, than_id, product_id,
                             quantity, price, discount, payment_method,
                             cost_per_meter_at_sale, margin, transaction_date)
                        VALUES
                            (NEW.organization_id,
                             v_retailer,
                             NEW.quotation_id,
                             v_than_id,
                             v_prod_id,
                             v_qty,
                             v_unit_price,
                             0.00,
                             'cash',
                             v_cost,
                             ROUND((v_unit_price - COALESCE(v_cost, 0)) * v_qty, 2),
                             CURDATE());

                        UPDATE thans
                        SET status          = CASE WHEN (remaining_stock - v_qty) <= 0 THEN 'sold_out' ELSE status END,
                            remaining_stock = remaining_stock - v_qty,
                            updated_at      = CURRENT_TIMESTAMP()
                        WHERE than_id = v_than_id
                          AND organization_id = NEW.organization_id;

                        INSERT INTO inventory_movements
                            (organization_id, than_id, movement_type, quantity, from_location, to_location,
                             reference_type, reference_id, notes, movement_date)
                        VALUES
                            (NEW.organization_id, v_than_id, 'stock_out', v_qty, v_loc, NULL,
                             'quotation', NEW.quotation_id,
                             CONCAT('Auto stock-out: quotation #', NEW.quotation_id, ' accepted'),
                             CURRENT_TIMESTAMP());
                    END LOOP;
                    CLOSE cur;
                END;
            END IF;
        END;
    `)

    await conn.query(`DROP TRIGGER IF EXISTS trg_quotation_lifecycle_guard;`)
    await conn.query(`
        CREATE TRIGGER trg_quotation_lifecycle_guard
        BEFORE UPDATE ON quotations
        FOR EACH ROW
        BEGIN
            IF OLD.status = 'accepted' AND NEW.status <> 'accepted' THEN
                SIGNAL SQLSTATE '45000'
                    SET MESSAGE_TEXT = 'Accepted quotation cannot revert status; issue a return/credit note instead';
            END IF;
            IF OLD.status = 'declined' AND NEW.status = 'accepted' THEN
                SIGNAL SQLSTATE '45000'
                    SET MESSAGE_TEXT = 'Declined quotation cannot be accepted directly';
            END IF;
        END;
    `)

    log('[migrate] 013_acid_constraints: completed!')
}

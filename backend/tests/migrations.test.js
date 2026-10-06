// backend/tests/migrations.test.js
// Tests for migration runner and SQL parser (Milestone 1)

import { describe, it } from 'node:test'
import assert           from 'node:assert/strict'
import { splitSqlStatements } from '../migrations/runner.js'

describe('migrations runner SQL parser', () => {
    it('splits standard semicolon-delimited SQL statements', () => {
        const sql = `
            SELECT 1;
            SELECT 2;
        `
        const stmts = splitSqlStatements(sql)
        assert.equal(stmts.length, 2)
        assert.equal(stmts[0], 'SELECT 1')
        assert.equal(stmts[1], 'SELECT 2')
    })

    it('ignores full-line comments and empty lines', () => {
        const sql = `
            -- Header comment
            CREATE TABLE test_a (id INT);
            -- Another comment

            CREATE TABLE test_b (id INT);
        `
        const stmts = splitSqlStatements(sql)
        assert.equal(stmts.length, 2)
        assert.equal(stmts[0], 'CREATE TABLE test_a (id INT)')
        assert.equal(stmts[1], 'CREATE TABLE test_b (id INT)')
    })

    it('correctly handles DELIMITER changes for triggers and stored procedures', () => {
        const sql = `
            DELIMITER ;;
            CREATE TRIGGER trg_test BEFORE INSERT ON test_table FOR EACH ROW
            BEGIN
                SET NEW.x = 1;
            END;;
            DELIMITER ;

            SELECT 3;
        `
        const stmts = splitSqlStatements(sql)
        assert.equal(stmts.length, 2)
        assert.ok(stmts[0].includes('CREATE TRIGGER trg_test'))
        assert.ok(stmts[0].includes('SET NEW.x = 1;'))
        assert.equal(stmts[1], 'SELECT 3')
    })
})

import { MigrationInterface, QueryRunner } from "typeorm";

export class InitialSchema1797278184130 implements MigrationInterface {
    name = 'InitialSchema1797278184130'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "users" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "email" text NOT NULL, "password" text NOT NULL, "full_name" text NOT NULL, "is_active" boolean NOT NULL DEFAULT true, "roles" text array NOT NULL DEFAULT '{admin}', "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_97672ac88f789774dd47f7c8be3" UNIQUE ("email"), CONSTRAINT "PK_a3ffb1c0c8416b9fc6f907b7433" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE TYPE "public"."invoices_status_enum" AS ENUM('PENDING', 'PAID', 'CANCELLED')`);
        await queryRunner.query(`CREATE TABLE "invoices" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "sii_number" integer, "purchase_order_number" character varying(50), "installment_number" integer NOT NULL DEFAULT '1', "issue_date" date NOT NULL, "due_date" date NOT NULL, "paid_at" date, "status" "public"."invoices_status_enum" NOT NULL DEFAULT 'PENDING', "net_amount" integer NOT NULL, "iva_amount" integer NOT NULL, "total_amount" integer NOT NULL, "credit_note_number" integer, "credit_note_date" date, "credit_note_reason" text, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "project_id" uuid NOT NULL, CONSTRAINT "UQ_78607ad767e6f775a91d371d111" UNIQUE ("sii_number"), CONSTRAINT "PK_668cef7c22a427fd822cc1be3ce" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "uq_active_invoice_installment" ON "invoices"  ("project_id", "installment_number") WHERE "status" != 'CANCELLED'`);
        await queryRunner.query(`CREATE TYPE "public"."purchase_documents_document_type_enum" AS ENUM('INVOICE', 'RECEIPT', 'DISPATCH_GUIDE', 'OTHER')`);
        await queryRunner.query(`CREATE TABLE "purchase_documents" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "document_type" "public"."purchase_documents_document_type_enum" NOT NULL DEFAULT 'INVOICE', "document_number" character varying(30) NOT NULL, "supplier" character varying(100), "supplier_rut" character varying(15), "purchase_date" date NOT NULL, "net_amount" integer NOT NULL, "iva_amount" integer NOT NULL, "total_amount" integer NOT NULL, "receipt_path" text, "notes" text, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_772d571d377c424c8a156415654" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE TABLE "materials" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "description" text NOT NULL, "net_amount" integer NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "project_id" uuid NOT NULL, "purchase_document_id" uuid NOT NULL, CONSTRAINT "PK_2fd1a93ecb222a28bef28663fa0" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE TYPE "public"."project_details_unit_enum" AS ENUM('GL', 'M2', 'ML', 'M3', 'UNI')`);
        await queryRunner.query(`CREATE TABLE "project_details" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "item_number" integer NOT NULL, "description" text NOT NULL, "quantity" integer NOT NULL, "unit_price" integer NOT NULL, "total" integer NOT NULL, "unit" "public"."project_details_unit_enum" NOT NULL DEFAULT 'GL', "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "project_id" uuid NOT NULL, CONSTRAINT "PK_0a526dd9b0c2eb6e9d67edd7da4" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE TYPE "public"."projects_status_enum" AS ENUM('PENDING', 'COMPLETED', 'CANCELLED')`);
        await queryRunner.query(`CREATE TYPE "public"."projects_payment_modality_enum" AS ENUM('SINGLE_PAYMENT', 'DOWN_PAYMENT', 'INSTALLMENTS')`);
        await queryRunner.query(`CREATE TABLE "projects" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "sheet" integer NOT NULL, "title" character varying NOT NULL, "work_place" character varying, "assignee" character varying, "date" date NOT NULL, "status" "public"."projects_status_enum" NOT NULL DEFAULT 'PENDING', "payment_modality" "public"."projects_payment_modality_enum" NOT NULL DEFAULT 'SINGLE_PAYMENT', "total_cost" integer NOT NULL DEFAULT '0', "general_expenses" integer NOT NULL DEFAULT '0', "utilities" integer NOT NULL DEFAULT '0', "total_net" integer NOT NULL DEFAULT '0', "pdf_path" text, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "client_id" uuid NOT NULL, CONSTRAINT "UQ_85388b5071e007d140b99425032" UNIQUE ("sheet"), CONSTRAINT "PK_6271df0a7aed1d6c0691ce6ac50" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE TABLE "clients" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "rut" character varying(12) NOT NULL, "name" text NOT NULL, "email" text, "phone" character varying(20), "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_16f43b045ab4abf7e2785532969" UNIQUE ("rut"), CONSTRAINT "PK_f1ab7cf3a5714dbc6bb4e1c28a4" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE TYPE "public"."debts_service_type_enum" AS ENUM('LUZ', 'AGUA', 'INTERNET', 'TELEFONIA', 'TAG', 'F29', 'PATENTE', 'OTRO')`);
        await queryRunner.query(`CREATE TABLE "debts" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "service_type" "public"."debts_service_type_enum" NOT NULL, "provider" character varying(100), "account_number" character varying(50), "period" character varying(7) NOT NULL, "due_date" date NOT NULL, "paid_at" date, "amount" integer NOT NULL, "is_paid" boolean NOT NULL DEFAULT false, "description" text, "receipt_path" text, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_4bd9f54aab9e59628a3a2657fa1" PRIMARY KEY ("id"))`);
        await queryRunner.query(`ALTER TABLE "invoices" ADD CONSTRAINT "FK_9ba18dbe4ea525518c4b32df4b6" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "materials" ADD CONSTRAINT "FK_748636505dc0988e23637c2a54c" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "materials" ADD CONSTRAINT "FK_acf2ab28f53e5660cf9797a27b1" FOREIGN KEY ("purchase_document_id") REFERENCES "purchase_documents"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "project_details" ADD CONSTRAINT "FK_cc514a0fcc085b035c22416208c" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "projects" ADD CONSTRAINT "FK_ca29f959102228649e714827478" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE NO ACTION ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "projects" DROP CONSTRAINT "FK_ca29f959102228649e714827478"`);
        await queryRunner.query(`ALTER TABLE "project_details" DROP CONSTRAINT "FK_cc514a0fcc085b035c22416208c"`);
        await queryRunner.query(`ALTER TABLE "materials" DROP CONSTRAINT "FK_acf2ab28f53e5660cf9797a27b1"`);
        await queryRunner.query(`ALTER TABLE "materials" DROP CONSTRAINT "FK_748636505dc0988e23637c2a54c"`);
        await queryRunner.query(`ALTER TABLE "invoices" DROP CONSTRAINT "FK_9ba18dbe4ea525518c4b32df4b6"`);
        await queryRunner.query(`DROP TABLE "debts"`);
        await queryRunner.query(`DROP TYPE "public"."debts_service_type_enum"`);
        await queryRunner.query(`DROP TABLE "clients"`);
        await queryRunner.query(`DROP TABLE "projects"`);
        await queryRunner.query(`DROP TYPE "public"."projects_payment_modality_enum"`);
        await queryRunner.query(`DROP TYPE "public"."projects_status_enum"`);
        await queryRunner.query(`DROP TABLE "project_details"`);
        await queryRunner.query(`DROP TYPE "public"."project_details_unit_enum"`);
        await queryRunner.query(`DROP TABLE "materials"`);
        await queryRunner.query(`DROP TABLE "purchase_documents"`);
        await queryRunner.query(`DROP TYPE "public"."purchase_documents_document_type_enum"`);
        await queryRunner.query(`DROP INDEX "public"."uq_active_invoice_installment"`);
        await queryRunner.query(`DROP TABLE "invoices"`);
        await queryRunner.query(`DROP TYPE "public"."invoices_status_enum"`);
        await queryRunner.query(`DROP TABLE "users"`);
    }

}

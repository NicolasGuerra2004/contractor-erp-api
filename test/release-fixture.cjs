// Only synthetic rows. The last sale deliberately arrives after staging.
const initial = `
INSERT INTO users(email,password,full_name) VALUES ('one@example.invalid','disabled','One'),('two@example.invalid','disabled','Two');
INSERT INTO clients(name,rut) VALUES ('A','11111111-1'),('B','12345678-5');
INSERT INTO projects(client_id,sheet,date,title,status,payment_modality,total_net,payment_plan,pdf_path)
 SELECT id,41,'2026-01-01','Base','COMPLETED','INSTALLMENTS',1000000,
 '[{"amount":595000},{"amount":357000},{"amount":238000}]','/api/v1/files/projects/base.pdf' FROM clients WHERE name='A';
INSERT INTO projects(client_id,sheet,date,title,status,total_net,additional_number,parent_project_id)
 SELECT client_id,41,date,'Extra','PAID',100000,1,id FROM projects;
INSERT INTO retired_documents(folder,source_id,object_url,retired_by)
 SELECT 'projects',p.id,'/api/v1/files/projects/old.pdf',u.id FROM projects p CROSS JOIN users u LIMIT 1;
INSERT INTO project_orders(project_id,number,date,pdf_path)
 SELECT id,'OC-A','2026-01-02','/api/v1/files/orders/order.pdf' FROM projects WHERE title='Base';
INSERT INTO project_details(project_id,item_number,description,quantity,unit_price,total,position)
 SELECT id,'1','Line',1,total_net,total_net,0 FROM projects;
INSERT INTO invoices(project_id,sii_number,installment_number,issue_date,due_date,paid_at,status,net_amount,iva_amount,total_amount,pdf_path,purchase_order_number)
 SELECT p.id,v.num,v.n,'2026-01-02','2026-02-01',v.paid::date,v.state::invoices_status_enum,v.net,v.vat,v.net+v.vat,
 CASE WHEN v.num IS NOT NULL THEN '/api/v1/files/invoices/'||v.num||'.pdf' END,'OC-A'
 FROM projects p CROSS JOIN (VALUES (71,1,'2026-01-03','PAID',500000,95000),
 (72,2,NULL,'PENDING',300000,57000),(NULL,3,NULL,'PENDING',200000,38000)) v(num,n,paid,state,net,vat)
 WHERE title='Base';
INSERT INTO invoices(project_id,sii_number,issue_date,due_date,status,net_amount,iva_amount,total_amount,credit_note_number,credit_note_date,credit_note_reason)
 SELECT id,73,'2026-01-01','2026-01-31','CANCELLED',100000,19000,119000,35,'2026-01-03','Correction' FROM projects WHERE title='Base';
INSERT INTO invoices(project_id,sii_number,issue_date,due_date,paid_at,status,net_amount,iva_amount,total_amount,pdf_path)
 SELECT id,74,'2026-01-04','2026-02-03','2026-01-05','PAID',99999,19000,118999,'/api/v1/files/invoices/74.pdf' FROM projects WHERE title='Extra';
INSERT INTO project_closure_adjustments(project_id,difference,reason)
 SELECT id,1,'Historical rounding' FROM projects WHERE title='Extra';
INSERT INTO purchase_documents(document_number,supplier,supplier_rut,purchase_date,net_amount,iva_amount,total_amount,receipt_path)
 VALUES('101','Supplier','11111111-1','2026-01-02',10000,1900,11900,'/api/v1/files/purchases/purchase.pdf');
INSERT INTO materials(description,net_amount,project_id,purchase_document_id)
 SELECT 'Material',10000,p.id,d.id FROM projects p,purchase_documents d WHERE p.title='Base';
INSERT INTO debts(service_type,period,amount,due_date,receipt_path) VALUES('LUZ','2026-01',15000,'2026-01-15','/api/v1/files/debts/utility.pdf');
`;
const late = `
WITH sale AS (
 INSERT INTO projects(client_id,sheet,date,title,status,total_net,payment_plan)
 SELECT id,42,'2026-03-01','Late','COMPLETED',780000,'[{"amount":928200}]' FROM clients WHERE name='B' RETURNING id)
INSERT INTO invoices(project_id,sii_number,issue_date,due_date,status,net_amount,iva_amount,total_amount,pdf_path)
 SELECT id,75,'2026-03-01','2026-03-31','PENDING',780000,148200,928200,'/api/v1/files/invoices/75.pdf' FROM sale`;
const totals = `
 WITH totals AS (
 SELECT p.sheet,p.additional_number,p.status,round(p.total_net*1.19)::int AS budget,
 coalesce(sum(i.iva_amount),0)::int AS vat,coalesce(sum(i.total_amount),0)::int AS billed,
 coalesce(sum(i.total_amount) FILTER (WHERE i.status='PAID'),0)::int AS paid
 FROM projects p LEFT JOIN invoices i ON i.project_id=p.id AND i.sii_number IS NOT NULL AND i.status<>'CANCELLED'
 GROUP BY p.id)
 SELECT *,budget-billed AS difference,billed-paid AS receivable FROM totals ORDER BY sheet,additional_number`;
const objects = {
  projects: ['base', 'old'],
  orders: ['order'],
  invoices: ['71', '72', '74', '75'],
  purchases: ['purchase'],
  debts: ['utility'],
  supports: [],
};
const syntheticBody = (key) =>
  Buffer.from('%PDF-1.7 synthetic ' + key + '\n%%EOF');
const storage = {
  async readVersion(key) {
    return require('node:stream').Readable.from([syntheticBody(key)]);
  },
  async onModuleInit() {},
  onModuleDestroy() {},
  async *list(folder) {
    for (const name of objects[folder])
      yield {
        name: name + '.pdf',
        size: syntheticBody(folder + '/' + name + '.pdf').length,
        mtime: new Date('2026-01-01T00:00:00Z'),
        etag: name,
      };
  },
};
module.exports = { initial, late, totals, storage };

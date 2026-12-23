import type { SelectQueryBuilder } from 'typeorm';
import { cleanRut } from '../common/utils/rut.util';
import type { Project } from './entities/project.entity';

const contains = (value: string) =>
  '%' + value.replace(/[\\%_]/g, '\\$&') + '%';

// Compose decomposed accents first. Keep ñ distinct even on ASCII-only case folds.
const searchText = (sql: string) =>
  `translate(normalize(${sql}, NFC), 'ÁÉÍÓÚÜáéíóúüÑ', 'AEIOUUaeiouuñ')`;

// The list has one row per project. Keep the exact import lookup independent.
export function searchProjects(list: SelectQueryBuilder<Project>, raw: string) {
  const term = raw.replace(/^#(?=\d+(?:-\d+)?$)/, '');
  const number =
    "concat(p.sheet, CASE WHEN p.additional_number > 0 THEN '-' || p.additional_number END)";
  const order =
    'SELECT 1 FROM project_orders o WHERE o.project_id=p.id AND o.number';
  const invoice =
    'SELECT 1 FROM invoices i WHERE i.project_id=p.id AND CAST(i.sii_number AS text)';
  const words = [...new Set(term.split(/\s+/))];
  const fields = searchText("concat_ws(' ',c.name,p.title,p.work_place)");
  const text = words.map((word, index) => {
    const key = 'word' + index;
    list.setParameter(key, contains(word));
    return fields + ' ILIKE ' + searchText(':' + key);
  });
  const matches = [
    '(' + text.join(' AND ') + ')',
    number + ' LIKE :pattern',
    'EXISTS (' + order + ' ILIKE :pattern)',
    'EXISTS (' + invoice + ' LIKE :pattern)',
  ];
  if (/^[\d. -]+[\dkK]$/.test(term)) {
    matches.push("replace(c.rut,'-','') LIKE :rut");
    list.setParameter('rut', contains(cleanRut(term).replace('-', '')));
  }
  list.andWhere('(' + matches.join(' OR ') + ')', {
    pattern: contains(term),
    exact: term,
  });
  return (
    'CASE WHEN ' +
    number +
    ' = :exact THEN 0 ' +
    'WHEN CAST(p.sheet AS text) = :exact THEN 1 ' +
    'WHEN EXISTS (' +
    order +
    ' = :exact) OR EXISTS (' +
    invoice +
    ' = :exact) THEN 2 ELSE 3 END'
  );
}

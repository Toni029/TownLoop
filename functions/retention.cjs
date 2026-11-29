const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
function protectedOrder(data, now) {
  if (['legalHold', 'evidenceHold', 'retentionHold', 'hold', 'holds', 'retention', 'evidence', 'reported', 'reportId']
    .some(key => data[key] && data[key] !== false) || data.reportIds?.length) return true;
  for (const key of ['retainUntil', 'retentionUntil', 'deleteAfter', 'retentionDueAt', 'retentionExpiresAt']) {
    const value = data[key];
    if (value == null || value === false) continue;
    const time = value.toMillis?.() ?? new Date(value).getTime();
    if (!Number.isFinite(time) || time > now) return true;
  }
  return false;
}
function eligible(data, now) {
  return data?.status === 'Done' && data.retentionVersion === 1 &&
    typeof data.completedAt?.toMillis === 'function' &&
    data.completedAt.toMillis() <= now - RETENTION_MS &&
    !protectedOrder(data, now);
}
async function deleteIfExpired(db, reference, now, dependencies) {
  if(reference.path!=='work_orders/'+reference.id)throw new Error('invalid_retention_target');
  const snapshot=await reference.get();
  if(!snapshot.exists||!eligible(snapshot.data(),now))return false;
  if(!dependencies)throw new Error('secure_retention_dependencies_required');
  try{
    const {removeRecord}=require('./secureRecordRemoval.cjs');
    const result=await removeRecord(db,{collection:'work_orders',id:reference.id},{
      ...dependencies,retentionEligible:record=>eligible(record,now),
    });
    return result.status==='removed';
  }catch(error){
    if(['failed-precondition','not-found','aborted'].includes(error.code))return false;
    throw error;
  }
}
module.exports = { RETENTION_MS, eligible, deleteIfExpired };

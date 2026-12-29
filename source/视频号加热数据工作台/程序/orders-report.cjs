function yuan(text) {
  const match = /^\s*[¥￥]\s*([\d,]+(?:\.\d+)?)\s*$/.exec(text ?? '');
  return match ? Number(match[1].replaceAll(',', '')) : null;
}

function itemFrom(report, row) {
  const plan = report.report === 'plans';
  const info = row[plan ? '计划信息' : '订单信息'];
  const match = /^(.*?)\s+(\S+)\s+(\d+(?:_\d+)+)$/.exec(info ?? '');
  if (!match) throw Error('官网行缺少名称、类型或编号：' + info);
  const kind = plan ? '长期计划' : '标准订单';
  const status = row[plan ? '计划状态' : '订单状态'];
  if (!status) throw Error('官网未返回状态：' + match[3]);
  const [spend, budget] = (row[plan ? '累积消耗' : '投放进度'] ?? '').split('/');
  return {kind, id:match[3], name:match[1], type:match[2], status, spentYuan:yuan(spend),
    budgetYuan:yuan(budget), sampledAt:report.capturedAt, sourceRow:row};
}


module.exports={itemFrom};

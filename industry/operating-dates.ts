import type { MerchantDate } from "@aihot/contracts/merchant-agenda";

// Independent editorial notes on public operating dates. Do not update checkedAt on a page read.
// Keep them out of the news pool: registration deadlines and selling periods are different from announcements.
export const operatingDates: readonly MerchantDate[] = [
  {
    platform: "抖音电商", kind: "意见征集", from: "2026-11-24", to: "2026-12-01", zone: "Asia/Shanghai",
    title: "抖音电商征集运营服务商分成规则意见",
    action: "11 月 24 日发布，意见反馈期至 12 月 1 日。与运营服务商合作的商家可抽查短视频引流后在直播间成交的订单。草案拟将这类订单排除在指定短视频分成之外，全店分成拟改为定向邀约。相关商家和服务商可到「规则众议院」反馈，结算以正式发布的规则为准。",
    sourceUrl: "https://school.jinritemai.com/doudian/web/articlev0/aJuCbZRak3ck", checkedAt: "2026-11-24T02:59:00Z",
  },
  {
    platform: "Etsy", kind: "生效", from: "2026-12-16", to: "2026-12-16", zone: "America/New_York",
    title: "Etsy 更新使用条款中的商家内容与 AI 使用说明",
    action: "Etsy 在 11 月 23 日说明已修改条款。经营 Etsy 店铺的商家可在 12 月 16 日生效前核对条款第 5 节，确认已上传的照片、视频或描述可以怎样用于平台的 AI 功能。条款仍允许 Etsy 及其伙伴将内容用于改善平台服务，新增说明限制以模仿卖家创作或复制其商品为目的的训练。",
    sourceUrl: "https://www.etsy.com/legal/terms-of-use/", checkedAt: "2026-11-24T02:54:00Z",
  },
  {
    platform: "天猫", kind: "申报截止", from: "2026-11-23", to: "2026-12-30", endsAt: "2026-12-30T18:00:00+08:00", zone: "Asia/Shanghai",
    title: "天猫 2027 年度商家续签",
    action: "11 月 16 日公告预计 11 月 23 日 10 时开始，12 月 30 日 18 时截止。合同于 11 月 23 日 10 时或之前签署的商家，可用主账号进入商家中心的续签服务专区，核对入口并完成协议签署。合同在该时点之后签署、服务期已至 2027 年 12 月 31 日的商家，本次无需续签。",
    sourceUrl: "https://rulechannel.tmall.com/?cId=396&ruleId=20011172&type=detail#/rule/detail?ruleId=20011172&cId=396", checkedAt: "2026-11-23T14:48:38Z",
  },
  {
    platform: "天猫", kind: "生效", from: "2026-11-26", to: "2026-11-26", zone: "Asia/Shanghai",
    title: "天猫生鲜规则新增食用农产品合格证要求",
    action: "11 月 19 日公示。销售水果、蔬菜（含人工种植的食用菌）、畜禽、禽蛋、养殖水产品等食用农产品的商家，可按批次向供应商核对承诺达标合格证，确认在售商品按法律法规附具相应证明。",
    sourceUrl: "https://rulechannel.tmall.com/?cId=395&ruleId=20011185&type=detail#/rule/detail?ruleId=20011185&cId=395", checkedAt: "2026-11-24T02:03:53Z",
  },
  {
    platform: "天猫", kind: "生效", from: "2026-11-26", to: "2026-11-26", zone: "Asia/Shanghai",
    title: "天猫黄金镶嵌首饰付款时限调整为 30 分钟",
    action: "11 月 19 日公示。天猫「黄金镶嵌首饰」二级类目下的订单，常规期间和大型活动期间的消费者付款时限均为 30 分钟。经营该类目的商家可先核对商品类目，再更新客服的付款时限答复。",
    sourceUrl: "https://rulechannel.tmall.com/?cId=395&ruleId=20011182&type=detail#/rule/detail?ruleId=20011182&cId=395", checkedAt: "2026-11-24T02:03:53Z",
  },
  {
    platform: "京东", kind: "生效", from: "2026-11-25", to: "2026-11-25", zone: "Asia/Shanghai",
    title: "京东店铺默认赋星调整生效",
    action: "公示明确默认赋星调整于 11 月 25 日生效。经营数据积累不足、处于默认赋星阶段的店铺，可在京麦后台核对星级及降星提示。整套星级规则公示到 12 月 17 日，预计 12 月 18 日生效，京东将另行发布正式规则。",
    sourceUrl: "https://learn-jdm.jd.com/knowledge/rule/detail?ruleId=1439919229509545984", checkedAt: "2026-11-23T14:48:39Z",
  },
  {
    platform: "微信小店", kind: "生效", from: "2026-11-26", to: "2026-11-26", zone: "Asia/Shanghai",
    title: "微信小店开始调整面点烘焙类目",
    action: "11 月 12 日公告。经营生鲜面点烘焙的商家，先检查原「面点」和「其他冷藏/冷冻食品」类目的在售链接及新类目要求。已有商品分批迁移，新商品按新类目发布。已售未完成的订单仍需在微信小店履约。",
    sourceUrl: "https://store.weixin.qq.com/chengzhang/article/wiki?category_key=growth_center_platform_notice&docid=10152&nonce=d17db016c1514ec5", checkedAt: "2026-11-23T09:58:12Z",
  },
  {
    platform: "微信小店", kind: "预计生效", from: "2026-11-27", to: "2026-11-27", zone: "Asia/Shanghai",
    title: "微信小店计划调整大闸蟹售后保障",
    action: "11 月 20 日公示，公示至 11 月 26 日。销售大闸蟹的商家可先核对商品页净重和数量、发货前的鲜活度检查，并留存称重和包装凭证。拟按死蟹比例与缺重情况分别处理售后，正式规则待平台另行发布。",
    sourceUrl: "https://store.weixin.qq.com/chengzhang/article/wiki?category_key=growth_center_rule_for_store&docid=10375&nonce=347632798b73e520", checkedAt: "2026-11-24T02:30:15Z",
  },
  {
    platform: "小红书", kind: "生效", from: "2026-11-24", to: "2026-11-24", zone: "Asia/Shanghai",
    title: "小红书店铺分新规生效",
    action: "11 月 17 日公示。除户外服务、线下生活服务及另有平台规定的商家外，可到千帆查看分批更新的店铺分。先核查物流异常订单、现货和预售订单从付款到揽收的用时，再检查客服和售后评价以及极差服务扣分。",
    sourceUrl: "https://school.xiaohongshu.com/rule/detail/17/119988", checkedAt: "2026-11-23T09:55:08Z",
  },
  {
    platform: "小红书", kind: "生效", from: "2026-12-01", to: "2026-12-01", zone: "Asia/Shanghai",
    title: "小红书官方直送切换电商标快并调整计费",
    action: "11 月 24 日公示。使用官方直送「电商特惠」的商家，可用常见包装复算成本。切换后体积重量的除数从 12000 改为 6000，计费取实际重量与体积重量中较高值。单个发货地点月均不足 300 单，每单另加 2 元。",
    sourceUrl: "https://school.xiaohongshu.com/rule/detail/18/119992", checkedAt: "2026-11-24T02:33:18Z",
  },
  {
    platform: "京东", kind: "生效", from: "2026-11-23", to: "2026-11-23", zone: "Asia/Shanghai",
    title: "京东第三方商家售后时限调整生效",
    action: "11 月 16 日修订。第三方商家和使用自主售后系统的商家，可先核对无需确认收货的退换单。物流妥投后须在 48 小时内处理，同时受消费者上传运单或上门取件成功后 7 个自然日的总时限约束。需确认收货的订单适用另一套时限。",
    sourceUrl: "https://learn-jdm.jd.com/knowledge/rule/detail?ruleId=2595", checkedAt: "2026-11-23T09:57:10Z",
  },
  {
    platform: "京东", kind: "公示截止", from: "2026-11-30", to: "2026-11-30", zone: "Asia/Shanghai",
    title: "京东国内部分类目服务费调整公示截止",
    action: "11 月 23 日公示。在京东销售教育教学一体机或电链锯、电剪类商品的商家，可先对照类目和拟调整的费用表试算成本。预计 12 月 1 日生效，公示结束后另行发布正式规则，实际费用以系统账单为准。",
    sourceUrl: "https://learn-jdm.jd.com/knowledge/rule/detail?ruleId=1441960588794118144", checkedAt: "2026-11-23T09:57:10Z",
  },
  {
    platform: "拼多多", kind: "生效", from: "2026-12-09", to: "2026-12-09", zone: "Asia/Shanghai",
    title: "拼多多重点工业产品管理规则生效",
    action: "11 月 23 日公示正式规则。销售监管清单内商品的商家可核对商品编码、进销记录和相应资质，并准备获知召回后停止销售、在店铺主页面公布信息的流程。国家层面重点工业产品规定自 12 月 1 日起另行适用。",
    sourceUrl: "https://mms.pinduoduo.com/other/rule?listId=&id=2529", checkedAt: "2026-11-23T09:57:10Z",
  },
  {
    platform: "拼多多", kind: "适配截止", from: "2026-11-30", to: "2026-11-30", zone: "Asia/Shanghai",
    title: "拼多多商品发布和编辑需在 12 月 1 日前适配新增资质",
    action: "11 月 16 日补充公告。维护拼多多商品发布和编辑工具的团队，需在 12 月 1 日前处理 3 类新增资质，并按类目规则接口返回值检查必填要求。可先用有新增要求和没有新增要求的类目分别测试，沿用上传图片、创建资质、绑定商品的流程。",
    sourceUrl: "https://open.pinduoduo.com/application/document/announcement?id=480", checkedAt: "2026-11-24T02:30:15Z",
  },
  {
    platform: "京东全球购", kind: "生效", from: "2026-11-23", to: "2026-11-23", zone: "Asia/Shanghai",
    title: "京东全球购商家违规管理总则生效",
    action: "11 月 16 日修订。京东全球购商家可核对商品下架、货款冻结等违规处置与申诉安排。收到违规处理后，可在总计 7 日内经商家后台申诉，平台审核时间除外。",
    sourceUrl: "https://jdw-rule.jd.hk/detail?btype=8&ruleId=617641874278191104", checkedAt: "2026-11-23T09:13:38Z",
  },
  {
    platform: "京东全球购", kind: "公示截止", from: "2026-11-30", to: "2026-11-30", zone: "Asia/Shanghai",
    title: "京东全球购部分类目资费公示期结束",
    action: "11 月 23 日开始公示。经营相关宠物类目的商家可核对拟调整的保证金和服务费。平台预计 12 月 1 日生效，公示结束后将另发正式规则，具体资费以系统账单为准。",
    sourceUrl: "https://jdw-rule.jd.hk/detail?ruleId=1441960951882043392", checkedAt: "2026-11-23T09:13:38Z",
  },
  {
    platform: "广东省税务局、广东省商务厅", kind: "意见征集", from: "2026-11-20", to: "2026-12-20", zone: "Asia/Shanghai",
    title: "广东跨境电商零售出口税收征管试点征求意见",
    action: "草案拟在广东省（不含深圳市）开展 9610 跨境电商零售出口试点。相关平台和商家可核对参与条件、代办出口报关及所得税预缴安排，通过广东税务意见征集栏目或邮寄反馈，邮寄以邮戳日期为准。试点实施以正式公告为准。",
    sourceUrl: "https://guangdong.chinatax.gov.cn/siteapps/webpage/gdtax/collect/myzj_discuss.jsp?id=4875&style=gdtax&view=1&webcode=gdsw&website=gdtax", checkedAt: "2026-11-23T05:58:43Z",
  },
  {
    platform: "浙江省税务局、浙江省商务厅", kind: "意见征集", from: "2026-11-20", to: "2026-12-20", zone: "Asia/Shanghai",
    title: "杭州跨境电商零售出口税收征管试点征求意见",
    action: "草案拟在杭州市开展 9610 跨境电商零售出口试点。当地相关平台和商家可核对参与条件、代办申报或凭证要求，通过公告所列电子邮件或邮寄渠道反馈。试点实施以正式公告为准。",
    sourceUrl: "https://zhejiang.chinatax.gov.cn/art/2026/11/20/art_23178_662417.html", checkedAt: "2026-11-23T05:58:43Z",
  },
  {
    platform: "临沂市人大常委会", kind: "生效", from: "2026-11-25", to: "2026-11-25", zone: "Asia/Shanghai",
    title: "临沂商城国际化促进条例施行",
    action: "9 月 23 日公布，适用临沂市行政区域内的临沂商城国际化工作。当地商户拟采用市场采购贸易方式或入驻跨境电商产业园，可向属地商务部门或商城国际贸易服务大厅核对适用资格、备案材料和办理入口。具体手续和条件以主管部门公布为准。",
    sourceUrl: "https://www.linyi.gov.cn/info/4971/516789.htm", checkedAt: "2026-11-23T14:29:17Z",
  },
  {
    platform: "北京市商务局", kind: "申报截止", from: "2026-11-27", to: "2026-11-27", zone: "Asia/Shanghai",
    title: "北京电商支持项目申报截止",
    action: "11 月 27 日对应数字化转型项目，以及年内已达标的平台带动和电商服务项目。核对本批资格，在北京市政府门户的「政策兑现」频道申报，并向属地区商务局或经开区商务金融局交两份盖章纸质材料。按 2026 年年度口径达标的平台带动和电商服务项目，另按 2027 年 3 月 1 日节点申报。",
    sourceUrl: "https://sw.beijing.gov.cn/zwxx/2024zcwj/2024gfxwj/202603/t20260330_4569435.html", checkedAt: "2026-11-23T09:06:33Z",
  },
  {
    platform: "市场监管总局", kind: "生效", from: "2026-12-01", to: "2026-12-01", zone: "Asia/Shanghai",
    title: "网络销售重点工业产品质量安全规定施行",
    action: "总局公布的 2026 年清单有 99 种产品。先查在售型号是否在清单内，再按所列类别在销售页展示相应许可证编号、强制认证证书编号或检验报告；可用对应链接。核对商品基本信息，并留存进销凭证至少三年。",
    sourceUrl: "https://www.samr.gov.cn/zw/zfxxgk/fdzdgknr/fgs/art/2025/art_ed09580528e343ebb9a294a752ab97d0.html", checkedAt: "2026-11-23T09:06:33Z",
  },
  {
    platform: "市场监管总局", kind: "生效", from: "2026-12-01", to: "2026-12-01", zone: "Asia/Shanghai",
    title: "食品召回办法施行，网店核对下架与公告流程",
    action: "核对网店的召回流程。食品经营者获知所售商品属于召回范围时，应立即停止经营、通知相关经营者，并在网店主页面醒目位置刊载召回公告。网络食品交易第三方平台应阻止相关食品继续销售并督促商家刊载公告。",
    sourceUrl: "https://www.samr.gov.cn/zw/zfxxgk/fdzdgknr/fgs/art/2026/art_d285e36b03ce4ce68832a098be50782f.html", checkedAt: "2026-11-23T09:06:33Z",
  },
  {
    platform: "市场监管总局", kind: "征求意见截止", from: "2026-12-10", to: "2026-12-10", zone: "Asia/Shanghai",
    title: "电子计价秤网络销售计量要求征求意见截止",
    action: "销售电子计价秤的商家可对照草案检查型式批准、进货记录和售后维修安排，并在征求意见期内反馈。公告日期为11月11日，现处意见征集阶段。",
    sourceUrl: "https://www.samr.gov.cn/xw/sj/art/2026/art_6684c2c179fa40ce96bf5873d84016a3.html", checkedAt: "2026-11-23T03:34:10+00:00",
  },
  {
    platform: "淘宝天猫", kind: "生效", from: "2026-11-13", to: "2026-11-13", zone: "Asia/Shanghai",
    title: "超级立减活动定制商品发货时效调整",
    action: "参加超级立减的定制商品，天猫商家按天猫物流时效规范、淘宝卖家按淘宝网发货规范核对发货时间。具体要求以活动报名页展示为准。",
    sourceUrl: "https://rulesale.taobao.com/?type=detail&ruleId=20011124&cId=342#/rule/detail?ruleId=20011124&cId=342", checkedAt: "2026-11-07T20:36:07+08:00",
  },
  {
    platform: "快手电商", kind: "征求意见截止", from: "2026-11-12", to: "2026-11-12", zone: "Asia/Shanghai",
    title: "达人违规引导交易处置细则征求意见截止", action: "直播或短视频带货团队可核对修订前后的处置表，并在11月12日前通过规则页反馈。当前公布的是征求意见稿。",
    sourceUrl: "https://edu.kwaixiaodian.com/rule/web/detail?id=v9jrbKHhJZ", checkedAt: "2026-11-07T12:20:06+00:00",
  },
  {
    platform: "快手电商", kind: "生效", from: "2026-11-13", to: "2026-11-13", zone: "Asia/Shanghai",
    title: "投资收藏品带货营销新规生效", action: "销售或推广钱币、邮票等收藏品时，核对是否暗示升值，或承诺代卖退出。首次达到严重情形会扣30分并停用购物车10天。",
    sourceUrl: "https://edu.kwaixiaodian.com/rule/web/detail?id=osKHdiwHuY", checkedAt: "2026-11-07T12:20:06+00:00",
  },
  {
    platform: "商务部", kind: "活动", from: "2026-11-07", to: "2026-11-30", zone: "Asia/Shanghai",
    title: "丝路云品电商月", action: "经营伙伴国进口商品的团队可查各地专场安排。全国活动已启动，具体选品和报名条件由各专场公布。",
    sourceUrl: "https://www.mofcom.gov.cn/xwfb/bldhd/art/2026/art_b6dad662ef3a46f6b6681b6a4e0869f0.html", checkedAt: "2026-11-07T10:27:18Z",
  },
  {
    platform: "苏宁易购", kind: "报名", from: "2026-09-28", to: "2026-11-13", zone: "Asia/Shanghai",
    title: "双十一活动海选报名", action: "先在商家工作台查看违规积分、店铺活跃度和服务体验，再提交商品。报名在 11 月 13 日 23:59 截止。",
    sourceUrl: "https://rule.suning.com/ruleInfo/ruleInfoDetail/GZ100007405.htm", checkedAt: "2026-11-07T10:27:18Z",
  },
  {
    platform: "抖音电商", kind: "报名", from: "2026-09-14", to: "2026-11-11", zone: "Asia/Shanghai",
    title: "抖音商城双十一招商", action: "在抖店活动广场核对单品报名价、到手价和库存。平台保留审核及取消不符合条件商品的权利。",
    sourceUrl: "https://school.jinritemai.com/doudian/web/articlev0/aJqWoaCZesUW", checkedAt: "2026-11-07T10:27:18Z",
  },
  {
    platform: "亚马逊美国站", kind: "费率", from: "2026-10-15", to: "2027-01-14", zone: "America/New_York",
    title: "旺季配送费适用期", action: "按商品重量、尺寸及履约方式核对费用预览，比较活动售价下的单件利润。FBA 与多渠道配送各有对应费表。",
    sourceUrl: "https://sellercentral.amazon.com/seller-forums/discussions/t/3e31fbb7-04e0-4ed4-873e-f74b1052e2ff", checkedAt: "2026-11-07T10:27:18Z",
  },
  {
    platform: "沃尔玛美国站", kind: "活动", from: "2026-11-12", to: "2026-11-15", zone: "America/New_York",
    title: "黑五首轮线上优惠", action: "检查活动商品在会员抢先购期间的备货和价格。部分线上优惠商品会先向 Walmart+ 会员开放 24 小时。",
    sourceUrl: "https://corporate.walmart.com/news/2026/10/walmart-unwraps-three-major-holiday-shopping-events", checkedAt: "2026-11-07T10:27:18Z",
  },
];

# P2-6 Toonflow 无限画布

状态：暂缓，架构级。

真实 Moyin 改造触点：ScriptView、director panels、timeline、project navigation 和所有对象选中状态。Moyin 当前剧本 -> 导演 -> 时间线是明确生产路径；若未来确有非线性编排需求，应先定义节点类型、引用关系、布局持久化、撤销/重做、缩放性能和与现有对象的双向映射，再评估画布。当前不替换既有工作台。


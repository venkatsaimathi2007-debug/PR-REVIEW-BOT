function calculateAverage(numbers) {
    console.log(numbers);

    let sum = 0;

    for (let i = 0; i < numbers.length; i++) {
        sum += numbers[i];
    }

    return sum / numbers.length;
}

calculateAverage([]);
console.log("Testing automatic PR file retrieval");
console.log("Day 5 live verification");
